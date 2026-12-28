function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function outOfStockCancelledEmailSubject(orderNumber: string): string {
  return `Sorry, we had to cancel order ${orderNumber} (out of stock)`
}

export interface OutOfStockCancelledEmailInput {
  orderNumber: string
  customerFirstName: string | null
  /** What ran out, e.g. "Boxy Tee (Black / L)". Empty when staff cancelled
   *  in bulk, where they don't pick the item. */
  outOfStockItems: string[]
  /** Money was actually received, so a refund is owed. False for Cash on
   *  Delivery and online checkouts that were never paid. */
  isPaid: boolean
  shopUrl: string
}

/**
 * Sent when staff cancel a storefront order with reason 'out_of_stock' (see
 * cancelOrder in server/admin/orders.ts). Nothing refunds a paid order
 * automatically, so the paid wording says the team will arrange it rather
 * than claiming it has already happened.
 */
export function outOfStockCancelledEmailHtml(
  input: OutOfStockCancelledEmailInput,
): string {
  const text = 'font-size: 15px; line-height: 1.6; color: #404040;'
  const greeting = input.customerFirstName
    ? `Hi ${escapeHtml(input.customerFirstName)},`
    : 'Hi,'
  const reason =
    input.outOfStockItems.length > 0
      ? `
      <p style="${text}">
        We're sorry, but we had to cancel your order because this ran out of stock:
      </p>
      <ul style="font-size: 15px; line-height: 1.8; color: #171717; font-weight: 600; padding-left: 20px; margin: 0 0 16px;">
        ${input.outOfStockItems.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}
      </ul>`
      : `
      <p style="${text}">
        We're sorry, but we had to cancel your order because an item in it ran out of stock.
      </p>`
  const payment = input.isPaid
    ? "You've already paid for this order, so our team will arrange your refund. If you have any questions about it, just reply to this email."
    : "You haven't been charged for this order, and there's nothing you need to do."

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 20px; color: #171717;">
      <p style="font-size: 13px; color: #737373; text-transform: uppercase; letter-spacing: 0.04em;">
        Order ${escapeHtml(input.orderNumber)}
      </p>
      <p style="${text}">${greeting}</p>${reason}
      <p style="${text}">The whole order was cancelled, so nothing from it will be shipped.</p>
      <p style="${text} font-weight: 600;">${payment}</p>
      <p style="${text}">
        If you'd still like something else, you're welcome to place a new order.
      </p>
      <p style="text-align: center; margin: 28px 0;">
        <a href="${escapeHtml(input.shopUrl)}" style="display: inline-block; background: #171717; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 12px 28px; border-radius: 6px;">
          See What's Available
        </a>
      </p>
      <p style="font-size: 13px; line-height: 1.6; color: #a3a3a3; margin-top: 24px;">
        Reply directly to this email and we'll get back to you.
      </p>
    </div>
  `
}
