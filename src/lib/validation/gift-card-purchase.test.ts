import { describe, expect, it } from 'vitest'
import { giftCardPurchaseSchema } from './gift-card-purchase'
import {
  giftCardEmailHtml,
  giftCardEmailSubject,
} from '#/lib/email/templates/gift-card'

const base = {
  amountCents: 200_000,
  buyerName: 'Ana',
  buyerEmail: 'Ana@Example.com',
}

describe('giftCardPurchaseSchema', () => {
  it('accepts the four amounts only', () => {
    for (const amountCents of [100_000, 200_000, 300_000, 500_000]) {
      expect(
        giftCardPurchaseSchema.safeParse({ ...base, amountCents }).success,
      ).toBe(true)
    }
    for (const amountCents of [1, 150_000, 1_000_000]) {
      expect(
        giftCardPurchaseSchema.safeParse({ ...base, amountCents }).success,
      ).toBe(false)
    }
  })

  it('lowercases the email and needs a name', () => {
    const parsed = giftCardPurchaseSchema.parse(base)
    expect(parsed.buyerEmail).toBe('ana@example.com')
    expect(
      giftCardPurchaseSchema.safeParse({ ...base, buyerName: ' ' }).success,
    ).toBe(false)
  })

  it('needs the recipient details only when sending as a gift', () => {
    expect(
      giftCardPurchaseSchema.safeParse({ ...base, forSomeoneElse: true })
        .success,
    ).toBe(false)
    expect(
      giftCardPurchaseSchema.safeParse({
        ...base,
        forSomeoneElse: true,
        recipientName: 'Ben',
        recipientEmail: 'ben@example.com',
      }).success,
    ).toBe(true)
  })
})

describe('gift card email', () => {
  const input = {
    code: '7K3M9QX2T4VB8NPA',
    amountCents: 200_000,
    toName: 'Ben',
    fromName: 'Ana <b>',
    message: 'Merry <script>',
    shopUrl: 'https://www.spades-official.com',
  }

  it('shows the formatted card number and amount, escaping what people typed', () => {
    const html = giftCardEmailHtml(input)
    expect(html).toContain('7K3M-9QX2-T4VB-8NPA')
    expect(html).toContain('₱2,000.00')
    expect(html).not.toContain('<script>')
    expect(html).toContain('Merry &lt;script&gt;')
  })

  it('subjects', () => {
    expect(giftCardEmailSubject(input)).toBe(
      'Ana <b> sent you a ₱2,000.00 Spades gift card',
    )
    expect(giftCardEmailSubject({ ...input, isBuyerCopy: true })).toBe(
      'Your ₱2,000.00 Spades gift card is ready',
    )
  })
})
