/**
 * Called from checkout/paypal-return.tsx's beforeLoad the moment the
 * customer's browser lands back on our site after approving payment on
 * PayPal — this is the primary confirmation path (unlike Xendit, which is
 * purely webhook-driven; see api/webhooks/paypal.ts for the safety-net
 * fallback covering a customer whose browser never makes it back here).
 *
 * Idempotent: checks for an already-minted order first, so a customer who
 * double-navigates back to this URL (or a race against the webhook) never
 * captures/mints twice — mintOrderFromReservation itself isn't idempotent,
 * this check is what makes the overall flow safe.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { capturePayPalOrder } from '#/lib/paypal/client'
import { centsToMajorUnits, majorUnitsToCents } from '#/lib/utils/money'
import { mintOrderFromReservation } from '#/server/checkout/mint-order'
import { releaseReservationStock } from '#/server/checkout/release-reservation'

export type PayPalCaptureResult =
  | {
      status: 'paid'
      orderNumber: string
      amount: number
      currency: string
      /** checkout_reservations.cart_id — threaded through to
       *  paypal-return.tsx's redirect so confirmation.tsx can fire
       *  checkout_order_success under the same cart_id the rest of the
       *  checkout funnel was tracked with (see lib/analytics/
       *  checkout-tracking.ts). Null only if the reservation row is gone
       *  by the time this resolves (shouldn't happen — nothing deletes
       *  it) — tracking just gets skipped in that case, nothing else
       *  depends on it. */
      cartId: string | null
    }
  | { status: 'failed' }

export const capturePayPalCheckout = createServerFn({ method: 'GET' })
  .validator(z.object({ reservationId: z.string().uuid() }))
  .handler(async ({ data }): Promise<PayPalCaptureResult> => {
    const admin = getSupabaseAdminClient()

    // Fetched up front since both the idempotent (existingOrder) and fresh
    // branches below need it, and this is the one place both look up by
    // reservation id.
    const { data: reservationCartRow } = await admin
      .from('checkout_reservations')
      .select('cart_id')
      .eq('id', data.reservationId)
      .maybeSingle()
    const cartId = reservationCartRow?.cart_id ?? null

    const { data: existingOrder, error: existingOrderError } = await admin
      .from('orders')
      .select('id, order_number, total_cents, currency')
      .eq('source', 'storefront')
      .eq('external_order_id', data.reservationId)
      .maybeSingle()
    if (existingOrderError) throw existingOrderError
    if (existingOrder) {
      // Reached when the webhook safety net (or an earlier call to this
      // same route — a double-tapped or bfcache-restored return link) beat
      // this call to minting the order. total_cents is always PHP-
      // internal (see place-order.ts) — using it directly here would
      // report the PHP figure mislabeled with the real charged currency
      // (e.g. "SGD 700.25" when SGD 26.00 was actually charged), silently
      // corrupting the Meta Pixel Purchase value this feeds. The payments
      // row's charged_amount_cents is the actual captured figure.
      const { data: payment } = await admin
        .from('payments')
        .select('charged_currency, charged_amount_cents')
        .eq('order_id', existingOrder.id)
        .neq('provider', 'gift_card')
        .maybeSingle()
      const currency = payment?.charged_currency ?? existingOrder.currency
      const amountCents =
        payment?.charged_amount_cents ?? existingOrder.total_cents
      return {
        status: 'paid',
        orderNumber: existingOrder.order_number,
        amount: centsToMajorUnits(amountCents, currency),
        currency,
        cartId,
      }
    }

    const { data: reservation, error: reservationError } = await admin
      .from('checkout_reservations')
      .select('*')
      .eq('id', data.reservationId)
      .maybeSingle()
    if (reservationError) throw reservationError
    if (!reservation || !reservation.paypal_order_id) {
      return { status: 'failed' }
    }

    const capture = await capturePayPalOrder(reservation.paypal_order_id)
    if (capture.status !== 'COMPLETED') {
      // Rare (e.g. a funding source PayPal declined at capture time,
      // despite the customer approving) — same treatment as Xendit's
      // FAILED webhook branch: give the stock back, forget the attempt.
      await releaseReservationStock(admin, reservation)
      return { status: 'failed' }
    }

    const chargedCurrency =
      capture.currencyCode !== 'PHP' ? capture.currencyCode : null
    const order = await mintOrderFromReservation(admin, reservation, {
      provider: 'paypal',
      providerReference: capture.captureId,
      chargedCurrency,
      chargedAmountCents: chargedCurrency
        ? majorUnitsToCents(Number(capture.amount), chargedCurrency)
        : null,
    })

    return {
      status: 'paid',
      orderNumber: order.orderNumber,
      amount: Number(capture.amount),
      currency: capture.currencyCode,
      cartId,
    }
  })

/**
 * Called from checkout/paypal-cancel.tsx when the customer backs out on
 * PayPal's own page ("Cancel and return to..."). No payment was ever
 * captured at this point — just give the stock back, same as an
 * abandoned/expired Xendit invoice.
 */
export const cancelPayPalCheckout = createServerFn({ method: 'GET' })
  .validator(z.object({ reservationId: z.string().uuid() }))
  .handler(async ({ data }): Promise<void> => {
    const admin = getSupabaseAdminClient()
    const { data: reservation, error } = await admin
      .from('checkout_reservations')
      .select('*')
      .eq('id', data.reservationId)
      .maybeSingle()
    if (error) throw error
    if (!reservation) return
    await releaseReservationStock(admin, reservation)
  })
