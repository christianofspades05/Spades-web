/**
 * Backstop for online (Xendit) checkouts that were started but never paid —
 * see place-order.ts: a `checkout_reservations` row is created and stock
 * reserved *before* the customer finishes paying, specifically so two
 * shoppers can't both be sold the last unit while one of them is still on
 * Xendit's payment page. No `orders` row exists for these until PAID. The
 * primary mechanism is Xendit's own invoice expiry (5 min, place-order.ts)
 * pushing an EXPIRED webhook event (xendit.ts) that releases the stock and
 * deletes the reservation almost immediately. This cron only matters if
 * that webhook never arrives — without it, an abandoned reservation would
 * hold its stock forever. Before releasing anything, it re-checks each
 * stale reservation's invoice status live with Xendit (same reasoning as
 * xendit.ts's own EXPIRED/FAILED branch) — a reservation can in principle
 * have actually been paid with its PAID webhook still delayed or lost by
 * the time this cron reaches it.
 *
 * COD orders never go through `checkout_reservations` at all — they're a
 * real, confirmed order the moment they're placed — so this cron has
 * nothing to do with them.
 *
 * Trigger via an external scheduler (cron-job.org, every 15 min) sending
 * `Authorization: Bearer $CRON_SECRET` — NOT added to vercel.json's cron
 * list, which is already at this Vercel plan's 2-daily-cron cap
 * (review-requests, sync-channels-daily), same reasoning as
 * api/cron/abandoned-cart.ts. Kept at this same route path (rather than
 * renamed to match what it now sweeps) so that external schedule doesn't
 * need reconfiguring.
 *
 * Also sweeps stale PENDING community-event registrations (see
 * 0106_community_events.sql / server/events/register.ts) the exact same
 * way — same invoice-duration math, same live-re-check-before-releasing
 * safety net — reusing this cron's existing 15-minute schedule rather than
 * requesting a third Vercel-cron slot this plan doesn't have room for.
 */
import { createFileRoute } from '@tanstack/react-router'

// Comfortably longer than the payment page's own life (5 minutes for
// invoices, just over 10 for Payment Sessions — see lib/xendit/client.ts)
// plus webhook delivery time, so this doesn't race the webhook — but short
// enough to not leave stock reserved for an hour if the webhook genuinely
// never arrives.
const EXPIRE_AFTER_MINUTES = 20

function isAuthorized(request: Request): boolean {
  const expected = process.env.CRON_SECRET
  if (!expected) {
    console.error('CRON_SECRET is not set — rejecting all cron requests.')
    return false
  }
  return request.headers.get('authorization') === `Bearer ${expected}`
}

export const Route = createFileRoute('/api/cron/expire-unpaid-orders')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isAuthorized(request)) {
          return new Response('Unauthorized', { status: 401 })
        }

        const { getSupabaseAdminClient } = await import('#/lib/supabase/admin')
        const { getXenditPaymentStatus } = await import('#/lib/xendit/client')
        const admin = getSupabaseAdminClient()

        const cutoff = new Date(
          Date.now() - EXPIRE_AFTER_MINUTES * 60_000,
        ).toISOString()

        const { data: staleReservations, error: staleError } = await admin
          .from('checkout_reservations')
          .select('*')
          .lt('created_at', cutoff)
          .is('released_at', null)
        if (staleError) throw staleError

        const expired: string[] = []
        const minted: string[] = []
        const failures: { reservationId: string; error: string }[] = []

        for (const reservation of staleReservations) {
          // Only true once the live re-check below confirms Xendit actually
          // has this as paid — gates the failure alert so an ordinary
          // transient error on a genuinely-never-paid reservation doesn't
          // page anyone.
          let moneyConfirmed = false
          try {
            // Same live re-check as the Xendit webhook's own EXPIRED/FAILED
            // branch (see api/webhooks/xendit.ts) — this reservation could
            // in principle have actually been paid moments before this cron
            // ran, with the PAID webhook itself still delayed or lost.
            // Trust Xendit's current status, not just "this is old", before
            // releasing stock out from under a real sale.
            let livePaid = false
            if (reservation.xendit_invoice_id) {
              // Invoice or Payment Session — paid covers SETTLED too.
              const liveInvoice = await getXenditPaymentStatus(
                reservation.xendit_invoice_id,
              )
              if (liveInvoice.paid) {
                moneyConfirmed = true
                const { majorUnitsToCents } = await import('#/lib/utils/money')
                const { mintOrderFromReservation } =
                  await import('#/server/checkout/mint-order')
                const chargedCurrency =
                  liveInvoice.currency && liveInvoice.currency !== 'PHP'
                    ? liveInvoice.currency
                    : null
                await mintOrderFromReservation(admin, reservation, {
                  provider: 'other',
                  providerReference: liveInvoice.id,
                  chargedCurrency,
                  chargedAmountCents: chargedCurrency
                    ? majorUnitsToCents(liveInvoice.amount, chargedCurrency)
                    : null,
                })
                minted.push(reservation.id)
                livePaid = true
              }
            }

            if (!livePaid) {
              const { releaseReservationStock } =
                await import('#/server/checkout/release-reservation')
              await releaseReservationStock(admin, reservation)
              expired.push(reservation.id)
            }
          } catch (err) {
            failures.push({
              reservationId: reservation.id,
              error: err instanceof Error ? err.message : String(err),
            })
            if (moneyConfirmed) {
              const { alertPaymentMintFailure } =
                await import('#/server/checkout/alert-payment-mint-failure')
              await alertPaymentMintFailure({
                provider: 'Xendit (cron backstop)',
                externalId: reservation.id,
                error: err,
              })
            }
          }
        }

        const { data: staleRegistrations, error: staleRegError } = await admin
          .from('event_registrations')
          .select('*')
          .eq('status', 'pending')
          .lt('created_at', cutoff)
        if (staleRegError) throw staleRegError

        const registrationsExpired: string[] = []
        const registrationsMinted: string[] = []
        const registrationFailures: {
          registrationId: string
          error: string
        }[] = []

        for (const registration of staleRegistrations) {
          let moneyConfirmed = false
          try {
            let livePaid = false
            if (registration.xendit_invoice_id) {
              const liveInvoice = await getXenditPaymentStatus(
                registration.xendit_invoice_id,
              )
              if (liveInvoice.paid) {
                moneyConfirmed = true
                const { mintEventRegistration } =
                  await import('#/server/events/mint-registration')
                await mintEventRegistration(admin, registration.id)
                registrationsMinted.push(registration.id)
                livePaid = true
              }
            }

            if (!livePaid) {
              const { releaseEventRegistration } =
                await import('#/server/events/release-registration')
              await releaseEventRegistration(admin, registration.id)
              registrationsExpired.push(registration.id)
            }
          } catch (err) {
            registrationFailures.push({
              registrationId: registration.id,
              error: err instanceof Error ? err.message : String(err),
            })
            if (moneyConfirmed) {
              const { alertPaymentMintFailure } =
                await import('#/server/checkout/alert-payment-mint-failure')
              await alertPaymentMintFailure({
                provider: 'Xendit (cron backstop — event registration)',
                externalId: registration.id,
                error: err,
              })
            }
          }
        }

        // Gift cards bought online whose webhook never arrived, plus ones
        // expired in the last 6 hours (a QR/e-wallet payment can land
        // seconds after its session expired, leaving the session EXPIRED):
        // re-check with Xendit; paid → create + email the card, else
        // expire the pending ones.
        const lateWindowStart = new Date(
          Date.now() - 6 * 60 * 60 * 1000,
        ).toISOString()
        const { data: stalePurchases, error: stalePurchaseError } = await admin
          .from('gift_card_purchases')
          .select('id, status, xendit_payment_id')
          .or(
            `and(status.eq.pending,created_at.lt.${cutoff}),and(status.eq.expired,expired_at.gt.${lateWindowStart})`,
          )
        if (stalePurchaseError) throw stalePurchaseError
        const giftCardPurchasesMinted: string[] = []
        const giftCardPurchasesExpired: string[] = []
        for (const purchase of stalePurchases) {
          let moneyConfirmed = false
          try {
            const { settleGiftCardPurchaseFromXendit, expireGiftCardPurchase } =
              await import('#/server/gift-cards/mint-purchase')
            const result = await settleGiftCardPurchaseFromXendit(
              admin,
              purchase.id,
              purchase.xendit_payment_id,
            )
            if (result === 'paid') {
              moneyConfirmed = true
              giftCardPurchasesMinted.push(purchase.id)
            } else if (purchase.status === 'pending') {
              await expireGiftCardPurchase(admin, purchase.id)
              giftCardPurchasesExpired.push(purchase.id)
            }
          } catch (err) {
            console.error('Gift card purchase sweep failed:', purchase.id, err)
            if (moneyConfirmed) {
              const { alertPaymentMintFailure } =
                await import('#/server/checkout/alert-payment-mint-failure')
              await alertPaymentMintFailure({
                provider: 'Xendit (cron backstop — gift card purchase)',
                externalId: purchase.id,
                error: err,
              })
            }
          }
        }

        // Gift card holds that never got attached to an order or
        // reservation (a checkout that crashed between holding the card and
        // saving the order) — given back after an hour. Holds tied to a
        // reservation are released with it, above.
        const { data: giftCardHoldsReleased, error: giftCardHoldError } =
          await admin.rpc('release_stale_gift_card_holds')
        if (giftCardHoldError) {
          console.error(
            'Failed to release stale gift card holds:',
            giftCardHoldError,
          )
        }

        return Response.json({
          giftCardHoldsReleased: giftCardHoldsReleased ?? 0,
          giftCardPurchasesMinted,
          giftCardPurchasesExpired,
          scanned: staleReservations.length,
          expired,
          minted,
          failures,
          registrationsScanned: staleRegistrations.length,
          registrationsExpired,
          registrationsMinted,
          registrationFailures,
        })
      },
    },
  },
})
