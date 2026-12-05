import { createServerFn } from '@tanstack/react-start'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { getCartToken } from '#/lib/cart/cart-cookie'

/**
 * Re-opens the shopper's own cart after an online payment didn't go
 * through, so they can retry or switch to COD without rebuilding it.
 *
 * place-order.ts marks the cart `converted` the moment an online checkout
 * starts, before the customer has paid. When the payment then fails
 * (confirmed live: Xendit rejecting bank-approved cards), the customer came
 * back to an empty cart and most gave up.
 *
 * Only re-opens when it's safe:
 *  - the cart belongs to this browser (cart cookie) and is `converted`;
 *  - a checkout_reservations row still exists for it. A paid reservation is
 *    deleted when its order is minted (mint_checkout_order), and COD never
 *    creates one, so a cart that became a real order never matches;
 *  - Xendit's live status for that reservation isn't paid (its webhooks can
 *    lag the actual payment by minutes).
 */
export const restoreCartAfterFailedPayment = createServerFn({
  method: 'POST',
}).handler(async (): Promise<{ restored: boolean }> => {
  const token = getCartToken()
  if (!token) return { restored: false }

  const admin = getSupabaseAdminClient()
  const { data: cart, error: cartError } = await admin
    .from('carts')
    .select('id, status')
    .eq('session_token', token)
    .maybeSingle()
  if (cartError) throw cartError
  if (!cart || cart.status !== 'converted') return { restored: false }

  const { data: reservation, error: reservationError } = await admin
    .from('checkout_reservations')
    .select('id, xendit_invoice_id')
    .eq('cart_id', cart.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (reservationError) throw reservationError
  if (!reservation) return { restored: false }

  if (reservation.xendit_invoice_id) {
    try {
      const { getXenditPaymentStatus } = await import('#/lib/xendit/client')
      const live = await getXenditPaymentStatus(reservation.xendit_invoice_id)
      if (live.paid) return { restored: false }
    } catch {
      // Can't confirm it's unpaid — leave the cart alone rather than risk
      // the customer ordering the same items twice.
      return { restored: false }
    }
  }

  const { error: updateError } = await admin
    .from('carts')
    .update({ status: 'active' })
    .eq('id', cart.id)
    .eq('status', 'converted')
  if (updateError) throw updateError

  return { restored: true }
})
