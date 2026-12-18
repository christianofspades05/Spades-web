import { useState } from 'react'
import { Card } from '#/components/admin/Card'
import { Badge } from '#/components/admin/Badge'
import {
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
} from '#/components/admin/ui'
import { missingItemLabel } from '#/lib/admin/missing-items'
import { getErrorMessage } from '#/lib/utils/errors'
import {
  recordMissingItems,
  setMissingItemReported,
  updateMissingItemNote,
} from '#/server/admin/missing-items'
import type { OrderMissingItemWithStaff } from '#/server/admin/missing-items'
import type { OrderItem } from '#/types/entities'

type Line = Pick<
  OrderItem,
  'id' | 'product_name_snapshot' | 'variant_label_snapshot' | 'quantity'
>

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

/** Inline label next to an order line, e.g. "Missing: 1 · Reported". */
export function MissingItemBadge({
  missing,
}: {
  missing: Pick<OrderMissingItemWithStaff, 'quantity_missing' | 'reported'>
}) {
  return (
    <Badge tone={missing.reported ? 'info' : 'critical'}>
      {missingItemLabel(missing.quantity_missing, missing.reported)}
    </Badge>
  )
}

/**
 * Staff checking a returned parcel record which units are missing, per
 * line, and whether it's been raised with the courier. Never changes
 * stock (missing units are just excluded from any restock on cancel).
 */
export function MissingItemsCard({
  orderId,
  items,
  missingItems,
  onChanged,
}: {
  orderId: string
  items: Line[]
  missingItems: OrderMissingItemWithStaff[]
  onChanged: () => void
}) {
  const byItem = new Map(missingItems.map((m) => [m.order_item_id, m]))
  const [editing, setEditing] = useState(false)
  const [qty, setQty] = useState<Record<string, number>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [noteEditId, setNoteEditId] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [error, setError] = useState<string | null>(null)

  function startEditing() {
    setQty(
      Object.fromEntries(
        items.map((i) => [i.id, byItem.get(i.id)?.quantity_missing ?? 0]),
      ),
    )
    setNotes(
      Object.fromEntries(
        items.map((i) => [i.id, byItem.get(i.id)?.note ?? '']),
      ),
    )
    setError(null)
    setEditing(true)
  }

  async function save() {
    setSaving(true)
    setError(null)
    try {
      // Only send lines that have or had a record.
      const changed = items.filter(
        (i) => (qty[i.id] ?? 0) > 0 || byItem.has(i.id),
      )
      if (changed.length > 0) {
        await recordMissingItems({
          data: {
            orderId,
            items: changed.map((i) => ({
              orderItemId: i.id,
              quantityMissing: qty[i.id] ?? 0,
              note: notes[i.id] ?? '',
            })),
          },
        })
      }
      setEditing(false)
      onChanged()
    } catch (e) {
      setError(getErrorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function toggleReported(m: OrderMissingItemWithStaff) {
    setBusyId(m.id)
    setError(null)
    try {
      await setMissingItemReported({
        data: { id: m.id, reported: !m.reported },
      })
      onChanged()
    } catch (e) {
      setError(getErrorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  async function saveNote(m: OrderMissingItemWithStaff) {
    setBusyId(m.id)
    setError(null)
    try {
      await updateMissingItemNote({ data: { id: m.id, note: noteDraft } })
      setNoteEditId(null)
      onChanged()
    } catch (e) {
      setError(getErrorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  const totalMissing = missingItems.reduce((s, m) => s + m.quantity_missing, 0)

  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
            Missing Items
          </h2>
          <p className="mt-0.5 text-xs text-neutral-500">
            {totalMissing > 0
              ? `${totalMissing} unit${totalMissing === 1 ? '' : 's'} missing from the returned parcel`
              : 'Checked the returned parcel? Record anything that didn’t come back.'}
          </p>
        </div>
        {!editing && (
          <button
            type="button"
            onClick={startEditing}
            className={buttonSecondaryClassName}
          >
            {missingItems.length > 0
              ? 'Edit missing items'
              : 'Record missing items'}
          </button>
        )}
      </div>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      {editing ? (
        <div className="flex flex-col gap-3">
          {items.map((item) => (
            <div
              key={item.id}
              className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-3 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-neutral-900">
                    {item.product_name_snapshot}
                  </p>
                  <p className="text-neutral-500">
                    {item.variant_label_snapshot &&
                      `${item.variant_label_snapshot} · `}
                    Qty {item.quantity}
                  </p>
                </div>
                <label className="flex items-center gap-2 text-neutral-700">
                  Missing
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={item.quantity}
                    value={qty[item.id] ?? 0}
                    onChange={(e) => {
                      const n = Math.max(
                        0,
                        Math.min(item.quantity, Number(e.target.value) || 0),
                      )
                      setQty((q) => ({ ...q, [item.id]: n }))
                    }}
                    className={`${inputClassName} w-20`}
                  />
                </label>
              </div>
              {(qty[item.id] ?? 0) > 0 && (
                <input
                  type="text"
                  placeholder="Note (e.g. parcel resealed, ticket #, who checked)"
                  maxLength={1000}
                  value={notes[item.id] ?? ''}
                  onChange={(e) =>
                    setNotes((n) => ({ ...n, [item.id]: e.target.value }))
                  }
                  className={`${inputClassName} w-full`}
                />
              )}
            </div>
          ))}
          <p className="text-xs text-neutral-500">
            Recording missing items doesn’t change stock. Missing units are left
            out when this order is cancelled and restocked.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className={buttonPrimaryClassName}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              disabled={saving}
              className={buttonSecondaryClassName}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : missingItems.length > 0 ? (
        <ul className="flex flex-col divide-y divide-neutral-100">
          {items
            .filter((i) => byItem.has(i.id))
            .map((item) => {
              const m = byItem.get(item.id)
              if (!m) return null
              return (
                <li key={item.id} className="flex flex-col gap-2 py-3 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-neutral-900">
                        {item.product_name_snapshot}
                      </p>
                      <p className="text-neutral-500">
                        {item.variant_label_snapshot &&
                          `${item.variant_label_snapshot} · `}
                        Ordered {item.quantity}
                      </p>
                    </div>
                    <MissingItemBadge missing={m} />
                  </div>

                  {noteEditId === m.id ? (
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        autoFocus
                        maxLength={1000}
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        className={`${inputClassName} w-full`}
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => saveNote(m)}
                          disabled={busyId === m.id}
                          className={buttonPrimaryClassName}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setNoteEditId(null)}
                          className={buttonSecondaryClassName}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="break-words text-neutral-600">
                      {m.note ? (
                        <>Note: {m.note}</>
                      ) : (
                        <span className="text-neutral-400">No note</span>
                      )}{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setNoteDraft(m.note ?? '')
                          setNoteEditId(m.id)
                        }}
                        className="text-xs font-medium text-neutral-500 underline underline-offset-2 hover:text-neutral-800"
                      >
                        {m.note ? 'Edit note' : 'Add note'}
                      </button>
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-neutral-500">
                      Recorded {formatDate(m.created_at)}
                      {m.created_by_name && ` by ${m.created_by_name}`}
                      {m.reported &&
                        m.reported_at &&
                        ` · Reported ${formatDate(m.reported_at)}${m.reported_by_name ? ` by ${m.reported_by_name}` : ''}`}
                    </p>
                    <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-neutral-700">
                      <input
                        type="checkbox"
                        checked={m.reported}
                        disabled={busyId === m.id}
                        onChange={() => toggleReported(m)}
                        className="h-4 w-4 rounded border-neutral-300"
                      />
                      Reported to courier
                    </label>
                  </div>
                </li>
              )
            })}
        </ul>
      ) : null}
    </Card>
  )
}
