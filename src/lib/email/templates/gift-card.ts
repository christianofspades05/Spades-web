import { formatCents } from '#/lib/utils/money'
import { formatGiftCardCode } from '#/lib/gift-cards/gift-card'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export interface GiftCardEmailInput {
  code: string
  amountCents: number
  /** Who the card is for (greeting). */
  toName: string
  /** Set when someone else bought it for them. */
  fromName?: string | null
  message?: string | null
  shopUrl: string
  /** True for the buyer's own copy of a card sent to someone else. */
  isBuyerCopy?: boolean
  recipientName?: string | null
}

export function giftCardEmailSubject(input: GiftCardEmailInput): string {
  const amount = formatCents(input.amountCents, 'PHP')
  if (input.isBuyerCopy) return `Your ${amount} Spades gift card is ready`
  return input.fromName
    ? `${input.fromName} sent you a ${amount} Spades gift card`
    : `Your ${amount} Spades gift card`
}

export function giftCardEmailHtml(input: GiftCardEmailInput): string {
  const amount = formatCents(input.amountCents, 'PHP')
  const intro = input.isBuyerCopy
    ? `Thanks for your purchase! We also emailed this card to ${escapeHtml(input.recipientName ?? 'them')}. Here's a copy for you:`
    : input.fromName
      ? `${escapeHtml(input.fromName)} sent you a Spades gift card.`
      : 'Thanks for your purchase! Here is your Spades gift card.'
  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 20px; color: #171717;">
      <p style="font-size: 16px;">Hi ${escapeHtml(input.toName)},</p>
      <p style="font-size: 15px; line-height: 1.6; color: #404040;">${intro}</p>
      ${
        input.message
          ? `<p style="font-size: 15px; line-height: 1.6; color: #404040; border-left: 3px solid #e5e5e5; padding-left: 12px; font-style: italic;">${escapeHtml(input.message)}</p>`
          : ''
      }
      <div style="background: #0a0a0a; color: #ffffff; border-radius: 16px; padding: 24px; margin: 24px 0;">
        <p style="margin: 0; font-size: 12px; letter-spacing: 0.2em; text-transform: uppercase; color: #a3a3a3;">Spades gift card</p>
        <p style="margin: 8px 0 16px; font-size: 32px; font-weight: 700;">${amount}</p>
        <p style="margin: 0; font-size: 12px; color: #a3a3a3;">Card number</p>
        <p style="margin: 4px 0 0; font-family: Menlo, Consolas, monospace; font-size: 20px; letter-spacing: 0.08em;">${formatGiftCardCode(input.code)}</p>
      </div>
      <p style="font-size: 14px; line-height: 1.6; color: #404040;">
        To use it, choose <strong>Pay with gift card</strong> at checkout and enter the card number.
        If your order costs more, you can pay the rest by Cash on Delivery or online.
        No change is given if your order costs less than the card. For deliveries in the Philippines.
      </p>
      <a href="${escapeHtml(input.shopUrl)}" style="display: inline-block; background: #0a0a0a; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; padding: 12px 24px; border-radius: 999px; margin-top: 8px;">
        Shop now
      </a>
      <p style="margin-top: 16px; font-size: 12px; line-height: 1.5; color: #a3a3a3;">Keep this card number private — anyone who has it can use it.</p>
    </div>
  `
}
