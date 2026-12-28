import { useState } from 'react'
import { Card } from '#/components/admin/Card'
import { buttonPrimaryClassName, inputClassName } from '#/components/admin/ui'
import { getErrorMessage } from '#/lib/utils/errors'
import { restockReturnedParcel } from '#/server/admin/missing-items'
import type { OrderItem, OrderMissingItem } from '#/types/entities'

type Line = Pick<
  OrderItem,
  'id' | 'product_name_snapshot' | 'variant_label_snapshot' | 'quantity'
>

/**
 * Shown on a TikTok Shop / Shopee order the platform cancelled after it
 * was packed or shipped (orders.restock_pending_since, migration 0161).
 * Its stock was NOT put back automatically; staff count what's actually in
 * the parcel and only those units are restocked. The rest go on Missing
 * Items.
 */
export function ParcelRestockCard({
  orderId,
  items,
  missingItems,
  pendingSince,
  onChanged,
}: {
  orderId: string
  items: Line[]
  /** Already recorded missing (e.g. on the Returned Items checklist). */
  missingItems: Pick<OrderMissingItem, 'order_item_id' | 'quantity_missing'>[]
  pendingSince: string
  onChanged: () => void
}) {
  const [qty, setQty] = useState<Record<string, number>>(() =>
    Object.fromEntries(
      items.map((i) => {
        const missing =
          missingItems.find((m) => m.order_item_id === i.id)
            ?.quantity_missing ?? 0
        return [i.id, Math.max(0, i.quantity - missing)]
      }),
    ),
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const missing = items.reduce(
    (sum, i) => sum + (i.quantity - (qty[i.id] ?? 0)),
    0,
  )
  const returned = items.reduce((sum, i) => sum + (qty[i.id] ?? 0), 0)

  async function save() {
    const message =
      missing > 0
        ? `Add ${returned} unit${returned === 1 ? '' : 's'} back to stock and record ${missing} as missing?`
        : `Add all ${returned} unit${returned === 1 ? '' : 's'} back to stock?`
    if (!window.confirm(message)) return
    setSaving(true)
    setError(null)
    try {
      await restockReturnedParcel({
        data: {
          orderId,
          items: items.map((i) => ({
            orderItemId: i.id,
            returnedQuantity: qty[i.id] ?? 0,
          })),
        },
      })
      onChanged()
    } catch (e) {
      setError(getErrorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="border-amber-300 bg-amber-50 p-5">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-amber-800">
        Stock on hold — parcel not back yet
      </h2>
      <p className="mt-1 text-sm text-amber-900">
        The platform cancelled this order after it was packed or shipped (
        {new Date(pendingSince).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
        })}
        ), so its stock was not added back. When the parcel is in your hands,
        open it, count each item, and confirm. Only what you count goes back
        into stock; anything missing is recorded on Missing Items.
      </p>
      <ul className="mt-4 flex flex-col gap-3">
        {items.map((i) => (
          <li
            key={i.id}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <span className="min-w-0 text-sm text-neutral-900">
              {i.product_name_snapshot}
              {i.variant_label_snapshot && (
                <span className="text-neutral-500">
                  {' '}
                  · {i.variant_label_snapshot}
                </span>
              )}
            </span>
            <label className="flex items-center gap-2 text-sm text-neutral-600">
              In parcel
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={i.quantity}
                value={qty[i.id] ?? 0}
                onChange={(e) =>
                  setQty({
                    ...qty,
                    [i.id]: Math.max(
                      0,
                      Math.min(i.quantity, Number(e.target.value) || 0),
                    ),
                  })
                }
                className={`${inputClassName} w-20`}
              />
              <span>of {i.quantity}</span>
            </label>
          </li>
        ))}
      </ul>
      {missing > 0 && (
        <p className="mt-3 text-xs font-medium text-red-600">
          {missing} unit{missing === 1 ? '' : 's'} will be recorded as missing.
        </p>
      )}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      <button
        type="button"
        onClick={save}
        disabled={saving}
        className={`${buttonPrimaryClassName} mt-4 w-full sm:w-auto`}
      >
        {saving ? 'Saving…' : 'Parcel is back — add to stock'}
      </button>
    </Card>
  )
}
