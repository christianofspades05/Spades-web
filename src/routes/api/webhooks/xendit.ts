/**
 * Xendit invoice webhook. Verifies the x-callback-token header against
 * XENDIT_WEBHOOK_VERIFICATION_TOKEN before trusting anything in the body —
 * without that check, anyone who found this URL could POST a fake "PAID"
 * event and get an order marked paid for free.
 *
 * `payload.external_id` is either a `checkout_reservations.id` (see
 * server/checkout/place-order.ts — online-payment checkouts never create an
 * `orders` row up front) or an `event_registrations.id` (community events,
 * see server/events/register.ts) — both are just uuids, so this resolves
 * against orders first, then reservations, then registrations. PAID mints
 * the real order/registration right here (via
 * server/checkout/mint-order.ts / server/events/mint-registration.ts,
 * shared with PayPal's own confirmation paths for orders). EXPIRED/FAILED
 * re-checks the invoice's live status with Xendit before touching
 * anything — confirmed live twice that Xendit can send an EXPIRED webhook
 * for an invoice that was actually paid moments earlier (its own internal
 * PAID confirmation lagging the payment by several minutes), which would
 * otherwise delete a paid order's reservation out from under it. Only once
 * live status confirms it's truly unpaid does this release the
 * reservation's stock (or the registration's slot) — nothing ever touches
 * `orders`/a confirmed registration for a genuinely abandoned/failed
 * payment.
 *
 * Idempotent by design: webhook_events is upserted on (source,
 * external_event_id, event_type) — event_type is part of the key so a
 * later lifecycle event (e.g. PAID) never overwrites an earlier one's row
 * (e.g. EXPIRED), preserving the full event history for debugging exactly
 * this kind of race. Since a reservation is deleted once resolved, a
 * retried event either still finds the reservation (safe to reprocess from
 * scratch) or finds the order it already produced via
 * `orders.external_order_id` and no-ops.
 */
import { createFileRoute } from '@tanstack/react-router'
import type { PaymentProvider } from '#/types/database.types'

// Dynamic imports (not top-level) are deliberate: routeTree.gen.ts imports
// every route file — including this one — eagerly so the client can build
// its route tree, and unlike createServerFn, a `server.handlers` route like
// this one doesn't get its server-only code split out of the client bundle
// automatically. A top-level import of admin.ts or xendit/client.ts would
// therefore run their browser guards in every visitor's browser. Importing
// them only inside the handler means that code never loads unless this
// handler actually executes, which only happens server-side.

interface XenditInvoiceWebhookPayload {
  id: string
  external_id: string
  status: string
  payment_channel?: string
  payment_method?: string
  currency?: string
  amount?: number
  [key: string]: unknown
}

/** Payment Session webhook (payment_session.completed / .expired) — the
 *  newer hosted checkout, see lib/xendit/client.ts. Normalized into the
 *  invoice shape below so everything after it is shared. */
interface XenditSessionWebhookPayload {
  event: string
  data: {
    payment_session_id: string
    reference_id: string
    status: string
    amount?: number
    currency?: string
    payment_id?: string | null
  }
}

function isSessionWebhook(body: unknown): body is XenditSessionWebhookPayload {
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as { event?: unknown }).event === 'string' &&
    typeof (body as { data?: unknown }).data === 'object'
  )
}

function mapPaymentProvider(
  payload: XenditInvoiceWebhookPayload,
): PaymentProvider {
  const channel = (payload.payment_channel ?? '').toUpperCase()
  const method = (payload.payment_method ?? '').toUpperCase()
  if (channel.includes('GCASH')) return 'gcash'
  if (channel.includes('MAYA') || channel.includes('PAYMAYA')) return 'paymaya'
  if (method.includes('CARD') || channel.includes('CARD')) return 'card'
  if (method.includes('BANK') || method.includes('VIRTUAL_ACCOUNT'))
    return 'bank_transfer'
  return 'other'
}

export const Route = createFileRoute('/api/webhooks/xendit')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const {
          isValidXenditWebhookToken,
          getXenditPaymentStatus,
          getXenditPaymentChannel,
        } = await import('#/lib/xendit/client')
        const { getSupabaseAdminClient } = await import('#/lib/supabase/admin')

        const callbackToken = request.headers.get('x-callback-token')
        if (!isValidXenditWebhookToken(callbackToken)) {
          return new Response('Invalid callback token', { status: 401 })
        }

        const rawBody: unknown = await request.json()
        const admin = getSupabaseAdminClient()

        // Both Xendit systems post here: legacy invoices (flat payload with
        // `status`) and Payment Sessions (`event` + `data`). Sessions are
        // normalized to the invoice shape — COMPLETED becomes PAID — so the
        // order/registration logic below handles both identically.
        let payload: XenditInvoiceWebhookPayload
        if (isSessionWebhook(rawBody)) {
          const { event, data } = rawBody
          if (
            event !== 'payment_session.completed' &&
            event !== 'payment_session.expired'
          ) {
            // Payment-level events (payment.capture etc.) usually duplicate
            // the session events. Exception: a payment that lands seconds
            // after its session expired only shows up here. For a gift card
            // purchase that isn't paid yet, confirm with Xendit and create
            // the card (idempotent); everything else is acknowledged only.
            if (event.startsWith('payment.') && data.reference_id) {
              const { data: purchase } = await admin
                .from('gift_card_purchases')
                .select('id, status, xendit_payment_id')
                .eq('id', data.reference_id)
                .maybeSingle()
              if (purchase && purchase.status !== 'paid') {
                const { settleGiftCardPurchaseFromXendit } =
                  await import('#/server/gift-cards/mint-purchase')
                try {
                  const result = await settleGiftCardPurchaseFromXendit(
                    admin,
                    purchase.id,
                    purchase.xendit_payment_id,
                  )
                  return Response.json({ received: true, giftCard: result })
                } catch (err) {
                  console.error('Late gift card payment failed:', err)
                  // Non-2xx so Xendit retries; the cron also re-checks.
                  return new Response('Gift card settle failed', {
                    status: 500,
                  })
                }
              }
            }
            return Response.json({ received: true, ignored: event })
          }
          const completed = event === 'payment_session.completed'
          const channel =
            completed && data.payment_id
              ? await getXenditPaymentChannel(data.payment_id)
              : null
          payload = {
            id: data.payment_session_id,
            external_id: data.reference_id,
            status: completed ? 'PAID' : 'EXPIRED',
            currency: data.currency,
            amount: data.amount,
            payment_channel: channel ?? undefined,
          }
        } else {
          payload = rawBody as XenditInvoiceWebhookPayload
        }

        // Upsert, not insert — Xendit may retry the same event if we didn't
        // respond 200 in time, and (source, external_event_id, event_type)
        // is unique. event_type is part of the key (not just source +
        // external_event_id) because external_event_id is the invoice's own
        // id, which stays the same across that invoice's whole lifecycle —
        // without event_type in the key, a later event (e.g. PAID) would
        // silently overwrite an earlier one's row (e.g. EXPIRED) on upsert,
        // erasing the evidence a status-race ever happened.
        await admin.from('webhook_events').upsert(
          {
            source: 'payment_provider',
            event_type: payload.status,
            external_event_id: payload.id,
            payload: rawBody as Record<string, unknown>,
            status: 'processing',
          },
          { onConflict: 'source,external_event_id,event_type' },
        )

        // Tracks whether Xendit has told us (via this webhook or the live
        // re-check below) that money actually changed hands, regardless of
        // which branch ends up throwing — the catch block uses this to
        // decide whether a failure needs a human alerted immediately versus
        // being an ordinary abandoned-checkout non-event.
        let moneyConfirmed = payload.status === 'PAID'

        try {
          // Resolve external_id against `orders` first — if a real order
          // already exists for it, this event (or an earlier PAID for the
          // same reservation) was already fully processed; no-op.
          const { data: existingOrder, error: existingOrderError } = await admin
            .from('orders')
            .select('id')
            .eq('source', 'storefront')
            .eq('external_order_id', payload.external_id)
            .maybeSingle()
          if (existingOrderError) throw existingOrderError

          if (!existingOrder) {
            const { data: reservation, error: reservationError } = await admin
              .from('checkout_reservations')
              .select('*')
              .eq('id', payload.external_id)
              .maybeSingle()
            if (reservationError) throw reservationError

            // Neither a product-order reservation — check event
            // registrations (community events, see
            // 0106_community_events.sql) before giving up. Same external_id
            // space (both are just uuids), no collision risk between the
            // two tables.
            const { data: registration, error: registrationError } =
              !reservation
                ? await admin
                    .from('event_registrations')
                    .select('*')
                    .eq('id', payload.external_id)
                    .maybeSingle()
                : { data: null, error: null }
            if (registrationError) throw registrationError

            // Then gift cards bought on the storefront (0150).
            const { data: giftCardPurchase, error: purchaseError } =
              !reservation && !registration
                ? await admin
                    .from('gift_card_purchases')
                    .select('id')
                    .eq('id', payload.external_id)
                    .maybeSingle()
                : { data: null, error: null }
            if (purchaseError) throw purchaseError

            if (!reservation && !registration && !giftCardPurchase) {
              throw new Error(
                `No order, reservation, event registration, or gift card purchase found for external_id ${payload.external_id}`,
              )
            }

            if (giftCardPurchase) {
              const { mintGiftCardPurchase, expireGiftCardPurchase } =
                await import('#/server/gift-cards/mint-purchase')
              if (payload.status === 'PAID') {
                await mintGiftCardPurchase(
                  admin,
                  giftCardPurchase.id,
                  mapPaymentProvider(payload),
                  payload.id,
                )
              } else if (
                payload.status === 'EXPIRED' ||
                payload.status === 'FAILED'
              ) {
                // Live re-check (session, then a payment that landed after
                // the session expired) before giving up on it.
                const { settleGiftCardPurchaseFromXendit } =
                  await import('#/server/gift-cards/mint-purchase')
                const result = await settleGiftCardPurchaseFromXendit(
                  admin,
                  giftCardPurchase.id,
                  payload.id,
                )
                if (result === 'paid') moneyConfirmed = true
                else await expireGiftCardPurchase(admin, giftCardPurchase.id)
              }
            } else if (registration) {
              const { mintEventRegistration } =
                await import('#/server/events/mint-registration')
              const { releaseEventRegistration } =
                await import('#/server/events/release-registration')

              if (payload.status === 'PAID') {
                await mintEventRegistration(admin, registration.id)
              } else if (
                payload.status === 'EXPIRED' ||
                payload.status === 'FAILED'
              ) {
                // Same live-re-check-before-releasing safety net as the
                // reservation branch below — see its own comment for why.
                const live = await getXenditPaymentStatus(payload.id)
                if (live.paid) {
                  moneyConfirmed = true
                  await mintEventRegistration(admin, registration.id)
                } else {
                  await releaseEventRegistration(admin, registration.id)
                }
              }
            } else if (reservation) {
              if (payload.status === 'PAID') {
                const { majorUnitsToCents } = await import('#/lib/utils/money')
                const { mintOrderFromReservation } =
                  await import('#/server/checkout/mint-order')

                // Xendit's payload is the authoritative record of what was
                // actually charged — overwrite our upfront (request-time)
                // estimate with it whenever present, in case the confirmed
                // amount ever differs (e.g. an FX rate that moved between
                // invoice creation and payment).
                const chargedCurrency =
                  payload.currency && payload.currency !== 'PHP'
                    ? payload.currency
                    : null
                await mintOrderFromReservation(admin, reservation, {
                  provider: mapPaymentProvider(payload),
                  providerReference: payload.id,
                  rawPayload: rawBody as Record<string, unknown>,
                  chargedCurrency,
                  chargedAmountCents:
                    chargedCurrency && typeof payload.amount === 'number'
                      ? majorUnitsToCents(payload.amount, chargedCurrency)
                      : null,
                })
              } else if (
                payload.status === 'EXPIRED' ||
                payload.status === 'FAILED'
              ) {
                // Before releasing anything, re-check the invoice's CURRENT
                // status directly with Xendit rather than trusting this
                // webhook's own (possibly stale) status. Confirmed live
                // twice: a customer paid within seconds of invoice
                // creation, but Xendit's own invoice record didn't reflect
                // PAID for ~5 more minutes (its own `updated` timestamp
                // lagged `paid_at` by that much) — long enough for an
                // EXPIRED sweep to fire for an invoice that was actually
                // already paid, deleting the reservation before the
                // (correct, but delayed) PAID webhook ever arrived to find
                // it. Re-fetching here closes that race regardless of
                // which side of Xendit's pipeline is slow.
                // (getXenditPaymentStatus counts SETTLED as paid too — an
                // invoice can already have moved past PAID by now.)
                const live = await getXenditPaymentStatus(payload.id)
                if (live.paid) {
                  moneyConfirmed = true
                  const { majorUnitsToCents } =
                    await import('#/lib/utils/money')
                  const { mintOrderFromReservation } =
                    await import('#/server/checkout/mint-order')
                  const chargedCurrency =
                    live.currency && live.currency !== 'PHP'
                      ? live.currency
                      : null
                  const liveChannel = live.paymentId
                    ? await getXenditPaymentChannel(live.paymentId)
                    : null
                  await mintOrderFromReservation(admin, reservation, {
                    provider: mapPaymentProvider({
                      ...payload,
                      payment_channel: liveChannel ?? payload.payment_channel,
                    }),
                    providerReference: live.id,
                    chargedCurrency,
                    chargedAmountCents: chargedCurrency
                      ? majorUnitsToCents(live.amount, chargedCurrency)
                      : null,
                  })
                } else {
                  // Genuinely abandoned (EXPIRED, never paid) or rejected
                  // (FAILED) as far as this live re-check can tell —
                  // release the stock, but keep the reservation row (see
                  // release-reservation.ts) in case a still-later PAID
                  // event proves this wrong too.
                  const { releaseReservationStock } =
                    await import('#/server/checkout/release-reservation')
                  await releaseReservationStock(admin, reservation)
                }
              }
            }
          }

          await admin
            .from('webhook_events')
            .update({
              status: 'processed',
              processed_at: new Date().toISOString(),
            })
            .eq('source', 'payment_provider')
            .eq('external_event_id', payload.id)
            .eq('event_type', payload.status)
        } catch (err) {
          await admin
            .from('webhook_events')
            .update({
              status: 'failed',
              error_message: err instanceof Error ? err.message : String(err),
            })
            .eq('source', 'payment_provider')
            .eq('external_event_id', payload.id)
            .eq('event_type', payload.status)
          if (moneyConfirmed) {
            const { alertPaymentMintFailure } =
              await import('#/server/checkout/alert-payment-mint-failure')
            await alertPaymentMintFailure({
              provider: 'Xendit',
              externalId: payload.external_id,
              error: err,
            })
          }
          throw err
        }

        return Response.json({ received: true })
      },
    },
  },
})
