import { formatCentsAsPHP } from '#/lib/utils/money'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export interface OrderUpdatedEmailInput {
  orderNumber: string
  customerFirstName: string | null
  items: { name: string; variantLabel: string | null; quantity: number }[]
  subtotalCents: number
  discountCents: number
  shippingCents: number
  totalCents: number
  isCod: boolean
}

export function orderUpdatedEmailSubject(orderNumber: string): string {
  return `Your order ${orderNumber} has been updated`
}

/** Sent when staff edit a storefront order's items (see updateOrderItems)
 *  — typically after calling the customer about an out-of-stock size —
 *  so they have the new items and total in writing. */
export function orderUpdatedEmailHtml(input: OrderUpdatedEmailInput): string {
  const greeting = input.customerFirstName
    ? `Hi ${escapeHtml(input.customerFirstName)},`
    : 'Hi,'
  const rows = input.items
    .map(
      (item) => `
        <tr>
          <td style="padding: 8px 0; font-size: 14px; color: #171717;">
            ${escapeHtml(item.name)}${item.variantLabel ? `<br /><span style="color: #737373; font-size: 13px;">${escapeHtml(item.variantLabel)}</span>` : ''}
          </td>
          <td style="padding: 8px 0; font-size: 14px; color: #404040; text-align: right; white-space: nowrap;">× ${item.quantity}</td>
        </tr>`,
    )
    .join('')
  const line = (label: string, cents: number, bold = false) => `
    <tr>
      <td style="padding: 4px 0; font-size: 14px; color: ${bold ? '#171717' : '#525252'}; ${bold ? 'font-weight: 600;' : ''}">${label}</td>
      <td style="padding: 4px 0; font-size: 14px; text-align: right; color: ${bold ? '#171717' : '#525252'}; ${bold ? 'font-weight: 600;' : ''}">${escapeHtml(formatCentsAsPHP(cents))}</td>
    </tr>`

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 20px; color: #171717;">
      <p style="font-size: 13px; color: #737373; text-transform: uppercase; letter-spacing: 0.04em;">
        Order ${escapeHtml(input.orderNumber)}
      </p>
      <p style="font-size: 15px; line-height: 1.6; color: #404040;">${greeting}</p>
      <p style="font-size: 15px; line-height: 1.6; color: #404040;">
        Your order has been updated. Here are your items now:
      </p>
      <table style="width: 100%; border-collapse: collapse; border-top: 1px solid #e5e5e5; border-bottom: 1px solid #e5e5e5; margin: 12px 0;">
        ${rows}
      </table>
      <table style="width: 100%; border-collapse: collapse; margin: 8px 0 16px;">
        ${line('Subtotal', input.subtotalCents)}
        ${input.discountCents > 0 ? line('Discount', -input.discountCents) : ''}
        ${line('Shipping', input.shippingCents)}
        ${line(input.isCod ? 'Total to pay on delivery' : 'Total', input.totalCents, true)}
      </table>
      <p style="font-size: 13px; line-height: 1.6; color: #a3a3a3; margin-top: 24px;">
        Something not right? Reply directly to this email and we'll get back to you.
      </p>
    </div>
  `
}
