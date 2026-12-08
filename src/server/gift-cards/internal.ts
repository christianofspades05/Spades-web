/**
 * Server-only gift card helpers. Import dynamically from inside a
 * createServerFn handler (never at the top of a module the browser loads).
 * Every balance change goes through the locking Postgres functions in
 * 0149_gift_cards.sql.
 */
import type { getSupabaseAdminClient } from '#/lib/supabase/admin'
import {
  GIFT_CARD_ERROR_MESSAGES,
  GIFT_CARD_FORFEITS_LEFTOVER,
  giftCardErrorMessage,
  normalizeGiftCardCode,
} from '#/lib/gift-cards/gift-card'

type Admin = ReturnType<typeof getSupabaseAdminClient>

export interface UsableGiftCard {
  id: string
  code: string
  balanceCents: number
}

/** Looks a card up without changing it. Throws a customer-facing error. */
export async function findUsableGiftCard(
  admin: Admin,
  rawCode: string,
): Promise<UsableGiftCard> {
  const code = normalizeGiftCardCode(rawCode)
  if (!code) throw new Error(GIFT_CARD_ERROR_MESSAGES.gift_card_not_found)
  const { data, error } = await admin
    .from('gift_cards')
    .select('id, code, balance_cents, status')
    .eq('code', code)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error(GIFT_CARD_ERROR_MESSAGES.gift_card_not_found)
  if (data.status !== 'active') {
    throw new Error(GIFT_CARD_ERROR_MESSAGES.gift_card_disabled)
  }
  if (data.balance_cents <= 0) {
    throw new Error(GIFT_CARD_ERROR_MESSAGES.gift_card_empty)
  }
  return { id: data.id, code: data.code, balanceCents: data.balance_cents }
}

/**
 * Locks the card and takes `amountCents` off it (plus the leftover, when
 * leftover is forfeited and the card covers the whole order). Refuses if
 * the balance moved since `findUsableGiftCard`.
 */
export async function holdGiftCard(
  admin: Admin,
  code: string,
  amountCents: number,
  coversTotal: boolean,
): Promise<{ redemptionId: string }> {
  const { data, error } = await admin.rpc('hold_gift_card', {
    p_code: code,
    p_amount_cents: amountCents,
    // Leftover only exists when the card covers the whole order.
    p_forfeit_leftover: coversTotal && GIFT_CARD_FORFEITS_LEFTOVER,
  })
  if (error) {
    const friendly = giftCardErrorMessage(error.message)
    throw friendly ? new Error(friendly) : error
  }
  return { redemptionId: data.redemptionId }
}

/** Gives a hold back to the card (checkout failed before an order existed). */
export async function releaseGiftCardHold(
  admin: Admin,
  redemptionId: string,
): Promise<void> {
  const { error } = await admin.rpc('release_gift_card_redemption', {
    p_redemption_id: redemptionId,
  })
  if (error) console.error('Failed to release gift card hold:', error)
}

/** Ties a hold to a real order and records the gift card payment. */
export async function captureGiftCardHold(
  admin: Admin,
  redemptionId: string,
  orderId: string,
): Promise<void> {
  const { error } = await admin.rpc('capture_gift_card_redemption', {
    p_redemption_id: redemptionId,
    p_order_id: orderId,
  })
  if (error) throw error
}

/** Ties a hold to an online checkout, so payment expiry releases it. */
export async function attachGiftCardHoldToReservation(
  admin: Admin,
  redemptionId: string,
  reservationId: string,
): Promise<void> {
  const { error } = await admin
    .from('gift_card_redemptions')
    .update({ reservation_id: reservationId })
    .eq('id', redemptionId)
    .eq('status', 'held')
  if (error) throw error
}
