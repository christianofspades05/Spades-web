import { formatCentsAsPHP } from '#/lib/utils/money'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * "Upload your fit, get ₱50 off" block appended under the items in the
 * post-delivery review-request email. One button per product (max 3),
 * each opening that product page with the upload form already open
 * (?upload=1). Leaves out the ₱ amount when the approval reward is off.
 */
export function renderFitUploadPromo(
  products: { name: string; slug: string }[],
  reward: { enabled: boolean; amountCents: number },
  siteUrl: string,
): string {
  if (products.length === 0) return ''
  const heading = reward.enabled
    ? `Upload your fit, get ${formatCentsAsPHP(reward.amountCents)} off`
    : 'Upload your fit'
  const buttons = products
    .slice(0, 3)
    .map(
      (p) =>
        `<a href="${escapeHtml(`${siteUrl}/products/${p.slug}?upload=1`)}" style="display: inline-block; margin: 4px 0; padding: 10px 16px; background: #171717; color: #ffffff; border-radius: 999px; font-size: 13px; font-weight: 600; text-decoration: none;">📸 ${escapeHtml(p.name)}</a>`,
    )
    .join('<br />')
  return `<div style="margin: 24px 0; padding: 16px; border: 1px solid #e5e5e5; border-radius: 12px; text-align: center;">
    <p style="margin: 0; font-size: 16px; font-weight: 700; color: #171717;">${escapeHtml(heading)}</p>
    <p style="margin: 6px 0 12px; font-size: 13px; color: #525252;">Share a photo wearing it — it helps other shoppers pick their size.${reward.enabled ? " Once it's approved, we'll email you a voucher." : ''}</p>
    ${buttons}
  </div>`
}
