/**
 * Gift card helpers shared by the server (checkout, admin) and the browser
 * (formatting what the customer typed). Nothing here touches a balance:
 * balances change only inside the Postgres functions in
 * supabase/migrations/0149_gift_cards.sql, which lock the card row first.
 */

/** Crockford base32: no I, L, O or U, so nothing is easy to misread. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const GIFT_CARD_CODE_LENGTH = 16 // 16 × 5 bits = 80 random bits

/**
 * The owner's rule: if the card is worth more than the order, the customer
 * gets no change and the leftover value is gone. Flip to false to keep the
 * leftover on the card for a later order instead.
 */
export const GIFT_CARD_FORFEITS_LEFTOVER = true

/** What customers can buy on the storefront (centavos). */
export const GIFT_CARD_DENOMINATIONS_CENTS = [
  100_000, 200_000, 300_000, 500_000,
] as const

/** Random card number, e.g. "7K3M9QX2T4VB8NPA" (stored without dashes). */
export function generateGiftCardCode(
  randomBytes: (n: number) => Uint8Array = (n) =>
    crypto.getRandomValues(new Uint8Array(n)),
): string {
  const bytes = randomBytes(GIFT_CARD_CODE_LENGTH)
  let code = ''
  // 256 is a multiple of 32, so masking the low 5 bits is unbiased.
  for (const byte of bytes) code += ALPHABET[byte & 31]
  return code
}

/**
 * What the customer typed → the stored form, or null if it can't be a card
 * number. Case, spaces and dashes don't matter, and the letters people
 * commonly mistake for digits (O, I, L) are read as 0 and 1.
 */
export function normalizeGiftCardCode(input: string): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
  if (cleaned.length !== GIFT_CARD_CODE_LENGTH) return null
  for (const ch of cleaned) if (!ALPHABET.includes(ch)) return null
  return cleaned
}

/** "7K3M9QX2T4VB8NPA" → "7K3M-9QX2-T4VB-8NPA". */
export function formatGiftCardCode(code: string): string {
  return code.match(/.{1,4}/g)?.join('-') ?? code
}

/** Shown to customers and on orders: only the last 4 characters. */
export function maskGiftCardCode(code: string): string {
  return `•••• ${code.slice(-4)}`
}

export interface GiftCardSplit {
  /** Taken off the order total by the card. */
  appliedCents: number
  /** Still to pay by COD or online payment. */
  remainderCents: number
  /** True when the card pays for the whole order. */
  coversTotal: boolean
  /** Taken off the card's balance (applied + forfeited). */
  debitCents: number
  /** Card value lost because no change is given. */
  forfeitedCents: number
  /** Left on the card afterwards. */
  balanceAfterCents: number
}

/**
 * How a card balance meets an order total.
 *   ₱2,000 card, ₱1,800 order → card pays ₱1,800, nothing left to pay,
 *     ₱200 forfeited (no change).
 *   ₱2,000 card, ₱2,500 order → card pays ₱2,000, ₱500 left to pay by COD
 *     or online.
 */
export function splitGiftCardPayment(
  totalCents: number,
  balanceCents: number,
  forfeitLeftover: boolean = GIFT_CARD_FORFEITS_LEFTOVER,
): GiftCardSplit {
  const total = Math.max(0, Math.round(totalCents))
  const balance = Math.max(0, Math.round(balanceCents))
  const appliedCents = Math.min(total, balance)
  const leftover = balance - appliedCents
  // Only a card that's actually used loses its leftover.
  const forfeitedCents = forfeitLeftover && appliedCents > 0 ? leftover : 0
  const debitCents = appliedCents + forfeitedCents
  return {
    appliedCents,
    remainderCents: total - appliedCents,
    coversTotal: total > 0 && appliedCents === total,
    debitCents,
    forfeitedCents,
    balanceAfterCents: balance - debitCents,
  }
}

/** Customer-facing text for the errors the Postgres functions raise. */
export const GIFT_CARD_ERROR_MESSAGES: Record<string, string> = {
  gift_card_not_found:
    "We couldn't find that gift card number. Please check it and try again.",
  gift_card_disabled: 'This gift card can no longer be used.',
  gift_card_empty: 'This gift card has no balance left.',
  gift_card_balance_changed:
    'This gift card was just used on another order. Please check it again.',
  gift_card_ph_only:
    'Gift cards can only be used for deliveries in the Philippines.',
}

export function giftCardErrorMessage(err: unknown): string | null {
  const message = err instanceof Error ? err.message : String(err)
  for (const [key, text] of Object.entries(GIFT_CARD_ERROR_MESSAGES)) {
    if (message.includes(key)) return text
  }
  return null
}
