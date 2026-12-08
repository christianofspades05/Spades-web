import { describe, expect, it } from 'vitest'
import {
  GIFT_CARD_CODE_LENGTH,
  GIFT_CARD_ERROR_MESSAGES,
  formatGiftCardCode,
  generateGiftCardCode,
  giftCardErrorMessage,
  maskGiftCardCode,
  normalizeGiftCardCode,
  splitGiftCardPayment,
} from './gift-card'

describe('splitGiftCardPayment', () => {
  it('₱2,000 card on a ₱1,800 order: covers it all, ₱200 forfeited (no change)', () => {
    expect(splitGiftCardPayment(180_000, 200_000, true)).toEqual({
      appliedCents: 180_000,
      remainderCents: 0,
      coversTotal: true,
      debitCents: 200_000,
      forfeitedCents: 20_000,
      balanceAfterCents: 0,
    })
  })

  it('keeps the leftover on the card when forfeiting is off', () => {
    const split = splitGiftCardPayment(180_000, 200_000, false)
    expect(split.debitCents).toBe(180_000)
    expect(split.forfeitedCents).toBe(0)
    expect(split.balanceAfterCents).toBe(20_000)
  })

  it('₱2,000 card on a ₱2,500 order: card used up, ₱500 left to pay', () => {
    expect(splitGiftCardPayment(250_000, 200_000, true)).toEqual({
      appliedCents: 200_000,
      remainderCents: 50_000,
      coversTotal: false,
      debitCents: 200_000,
      forfeitedCents: 0,
      balanceAfterCents: 0,
    })
  })

  it('exact amount: covers it, nothing forfeited', () => {
    const split = splitGiftCardPayment(200_000, 200_000, true)
    expect(split.coversTotal).toBe(true)
    expect(split.remainderCents).toBe(0)
    expect(split.forfeitedCents).toBe(0)
  })

  it('a ₱0 order or an empty card applies nothing', () => {
    expect(splitGiftCardPayment(0, 200_000).appliedCents).toBe(0)
    expect(splitGiftCardPayment(0, 200_000).coversTotal).toBe(false)
    expect(splitGiftCardPayment(0, 200_000).debitCents).toBe(0)
    expect(splitGiftCardPayment(150_000, 0).remainderCents).toBe(150_000)
  })

  it('always adds up', () => {
    for (const [total, balance] of [
      [1, 1],
      [99_999, 100_000],
      [100_001, 100_000],
      [123_456, 7_890],
    ]) {
      const s = splitGiftCardPayment(total, balance)
      expect(s.appliedCents + s.remainderCents).toBe(total)
      expect(s.debitCents + s.balanceAfterCents).toBe(balance)
    }
  })
})

describe('card numbers', () => {
  it('generates 16 characters from the unambiguous alphabet', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateGiftCardCode()
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/)
      expect(code).toHaveLength(GIFT_CARD_CODE_LENGTH)
    }
  })

  it('is driven by the random source', () => {
    const zeros = generateGiftCardCode((n) => new Uint8Array(n))
    expect(zeros).toBe('0000000000000000')
    const maxed = generateGiftCardCode((n) => new Uint8Array(n).fill(255))
    expect(maxed).toBe('ZZZZZZZZZZZZZZZZ')
  })

  it('does not repeat', () => {
    const codes = new Set(
      Array.from({ length: 1000 }, () => generateGiftCardCode()),
    )
    expect(codes.size).toBe(1000)
  })

  it('reads what customers type: case, dashes, spaces, O/I/L', () => {
    expect(normalizeGiftCardCode('7k3m-9qx2-t4vb-8npa')).toBe(
      '7K3M9QX2T4VB8NPA',
    )
    expect(normalizeGiftCardCode(' 7K3M 9QX2 T4VB 8NPA ')).toBe(
      '7K3M9QX2T4VB8NPA',
    )
    expect(normalizeGiftCardCode('O0IL-0000-0000-0000')).toBe(
      '0011000000000000',
    )
  })

  it('rejects anything that cannot be a card number', () => {
    expect(normalizeGiftCardCode('')).toBeNull()
    expect(normalizeGiftCardCode('7K3M-9QX2-T4VB')).toBeNull()
    expect(normalizeGiftCardCode('7K3M-9QX2-T4VB-8NPAX')).toBeNull()
    expect(normalizeGiftCardCode('UUUU-0000-0000-0000')).toBeNull()
    expect(normalizeGiftCardCode("7K3M'9QX2T4VB8NP")).toBeNull()
  })

  it('formats and masks', () => {
    expect(formatGiftCardCode('7K3M9QX2T4VB8NPA')).toBe('7K3M-9QX2-T4VB-8NPA')
    expect(maskGiftCardCode('7K3M9QX2T4VB8NPA')).toBe('•••• 8NPA')
  })
})

describe('giftCardErrorMessage', () => {
  it('turns database errors into customer text', () => {
    expect(giftCardErrorMessage(new Error('gift_card_balance_changed'))).toBe(
      GIFT_CARD_ERROR_MESSAGES.gift_card_balance_changed,
    )
    expect(giftCardErrorMessage('P0001: gift_card_disabled')).toBe(
      GIFT_CARD_ERROR_MESSAGES.gift_card_disabled,
    )
    expect(giftCardErrorMessage(new Error('something else'))).toBeNull()
  })
})
