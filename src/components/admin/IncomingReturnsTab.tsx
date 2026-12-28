import { Link } from '@tanstack/react-router'
import { Card } from '#/components/admin/Card'
import { formatCentsAsPHP } from '#/lib/utils/money'
import type { IncomingReturn } from '#/server/admin/analytics'
import type { OrderSource } from '#/types/entities'

const SOURCE_LABELS: Record<OrderSource, string> = {
  storefront: 'Online Store',
  admin: 'Admin (manual)',
  tiktok_shop: 'TikTok Shop',
  shopee: 'Shopee',
  lazada: 'Lazada',
}

/** Marketplace returns the buyer has shipped back that we haven't marked
 *  received yet (Returns Management > Incoming Returns). */
export function IncomingReturnsTab({
  rows,
  channel,
}: {
  rows: IncomingReturn[]
  channel: OrderSource | undefined
}) {
  const filtered = channel ? rows.filter((r) => r.source === channel) : rows
  const totalRefundCents = filtered.reduce(
    (sum, r) => sum + r.refundAmountCents,
    0,
  )

  return (
    <div>
      <p className="mb-4 text-sm text-neutral-500">
        Returns the buyer has already shipped back but we haven't marked
        received yet. TikTok Shop gives the buyer's return parcel its own
        tracking number (different from the order's original one), shown below
        once the buyer ships it. "Last synced" is when our system last saw this
        return change, not a delivery promise. This is a live snapshot.
      </p>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Card className="p-5">
          <p className="text-xs text-neutral-500">Incoming Returns</p>
          <p className="mt-1 text-xl font-semibold text-amber-600">
            {filtered.length}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-neutral-500">Refund Value at Stake</p>
          <p className="mt-1 text-xl font-semibold text-neutral-900">
            {formatCentsAsPHP(totalRefundCents)}
          </p>
        </Card>
      </div>

      {filtered.length === 0 ? (
        <p className="mt-4 text-sm text-neutral-400">
          No returns are currently marked as shipped-back-and-awaiting- receipt.
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-neutral-200 text-left text-xs text-neutral-500">
                <th className="py-2 pr-4 font-medium">Order</th>
                <th className="py-2 pr-4 font-medium">Customer</th>
                <th className="py-2 pr-4 font-medium">Channel</th>
                <th className="py-2 pr-4 font-medium">Return Tracking</th>
                <th className="py-2 pr-4 font-medium">Reason</th>
                <th className="py-2 pr-4 font-medium">Requested</th>
                <th className="py-2 pr-4 font-medium">Last Synced</th>
                <th className="py-2 pr-4 text-right font-medium">Refund</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr
                  key={r.id}
                  className="border-b border-neutral-100 last:border-0"
                >
                  <td className="py-2 pr-4">
                    <Link
                      to="/admin/orders/$orderId"
                      params={{ orderId: r.orderId }}
                      className="font-medium text-neutral-900 hover:underline"
                    >
                      {r.orderNumber}
                    </Link>
                  </td>
                  <td className="py-2 pr-4 text-neutral-600">
                    {r.customerName}
                  </td>
                  <td className="py-2 pr-4 text-neutral-600">
                    {SOURCE_LABELS[r.source]}
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    {r.returnTrackingNumber ? (
                      <>
                        <span className="font-mono text-neutral-900 select-all">
                          {r.returnTrackingNumber}
                        </span>
                        {r.returnCarrier && (
                          <span className="block text-xs text-neutral-500">
                            {r.returnCarrier}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-neutral-400">—</span>
                    )}
                  </td>
                  <td className="py-2 pr-4 text-neutral-600">{r.reason}</td>
                  <td className="py-2 pr-4 whitespace-nowrap text-neutral-500">
                    {new Date(r.requestedAt).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                    })}
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap text-neutral-500">
                    {new Date(r.lastSyncedAt).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                    })}
                  </td>
                  <td className="py-2 pr-4 text-right text-neutral-900">
                    {formatCentsAsPHP(r.refundAmountCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
