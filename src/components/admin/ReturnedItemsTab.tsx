import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Card } from '#/components/admin/Card'
import { inputClassName } from '#/components/admin/ui'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { storeLocalDateKey } from '#/lib/utils/date-range'
import {
  filterParcels,
  filterParcelsByKind,
  groupParcelsByDate,
  isIssueOutcome,
  isParcelSettled,
  matchesParcelSearch,
  shiftDateKey,
  summarizeParcels,
} from '#/lib/admin/returned-items'
import type {
  ReturnedItemsFilter,
  ReturnedParcel,
  ReturnedParcelKindFilter,
  ReturnedParcelOutcome,
} from '#/lib/admin/returned-items'
import {
  getReturnedItems,
  setReturnedParcelCheck,
} from '#/server/admin/returned-items'
import type { OrderSource } from '#/types/entities'

const SOURCE_LABELS: Record<OrderSource, string> = {
  storefront: 'Online Store',
  admin: 'Admin',
  tiktok_shop: 'TikTok Shop',
  shopee: 'Shopee',
  lazada: 'Lazada',
}

const MISSING_DAY_OPTIONS = [7, 14, 30] as const
type MissingDays = (typeof MISSING_DAY_OPTIONS)[number]

function todayKey(): string {
  return storeLocalDateKey(new Date().toISOString())
}

function formatDay(dateKey: string): string {
  return new Date(`${dateKey}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Manila',
  })
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong'
}

export function ReturnedItemsTab({
  channel,
}: {
  channel: OrderSource | undefined
}) {
  const [mode, setMode] = useState<'day' | 'missing'>('day')
  const [date, setDate] = useState(todayKey)
  const [missingDays, setMissingDays] = useState<MissingDays>(14)
  const [filter, setFilter] = useState<ReturnedItemsFilter>('all')
  const [kind, setKind] = useState<ReturnedParcelKindFilter>('all')
  const [search, setSearch] = useState('')
  const [parcels, setParcels] = useState<ReturnedParcel[]>([])
  const [checksAvailable, setChecksAvailable] = useState(true)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const requestId = useRef(0)

  const today = todayKey()
  const range =
    mode === 'day'
      ? { from: date, to: date }
      : { from: shiftDateKey(today, -(missingDays - 1)), to: today }

  useEffect(() => {
    const id = ++requestId.current
    setLoading(true)
    setLoadError(null)
    getReturnedItems({ data: range })
      .then((result) => {
        if (id !== requestId.current) return
        setParcels(result.parcels)
        setChecksAvailable(result.checksAvailable)
      })
      .catch((err: unknown) => {
        if (id !== requestId.current) return
        setLoadError(errorMessage(err))
        setParcels([])
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false)
      })
    // range is derived from from/to only.
  }, [range.from, range.to])

  // While another day loads, show nothing rather than the previous day's
  // parcels under the new date.
  const inChannel = useMemo(() => {
    if (loading) return []
    return channel ? parcels.filter((p) => p.source === channel) : parcels
  }, [parcels, channel, loading])
  const kindCounts = {
    all: inChannel.length,
    buyer_return: inChannel.filter((p) => p.kind === 'buyer_return').length,
    rts: inChannel.filter((p) => p.kind === 'rts').length,
  }
  // Return type narrows the totals like the page's channel filter does;
  // search only narrows the list, so the totals stay the day's checklist.
  const inKind = filterParcelsByKind(inChannel, kind)
  const summary = summarizeParcels(inKind)
  const effectiveFilter: ReturnedItemsFilter =
    mode === 'missing' ? 'missing' : filter
  const visible = filterParcels(inKind, effectiveFilter).filter((p) =>
    matchesParcelSearch(p, search),
  )
  const groups = groupParcelsByDate(visible)

  function updateParcel(
    key: string,
    patch: Pick<ReturnedParcel, 'check'> &
      Partial<Pick<ReturnedParcel, 'items'>>,
  ) {
    setParcels((prev) =>
      prev.map((p) => (p.key === key ? { ...p, ...patch } : p)),
    )
  }

  return (
    <div>
      <p className="mb-4 text-sm text-neutral-500">
        Every parcel a channel says came back to us on a day: TikTok Shop and
        Shopee returns the platform completed, plus failed deliveries (Online
        Store failed-delivery cancels and TikTok "Package delivery failed").
        Tick <span className="font-medium text-neutral-700">Received</span> as
        you unpack each one, or mark{' '}
        <span className="font-medium text-neutral-700">Missing items</span> /{' '}
        <span className="font-medium text-neutral-700">Different items</span> if
        it isn't right. Anything left unchecked stays on the Missing list to
        follow up with the courier or platform.
      </p>

      {!checksAvailable && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Ticks can't be saved yet: the database update for this checklist
          (migration 0159) hasn't been applied.
        </div>
      )}

      {/* Controls */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="flex rounded-full border border-neutral-200 bg-white p-0.5 text-sm">
          {(
            [
              { key: 'day', label: 'By day' },
              { key: 'missing', label: 'Missing, past days' },
            ] as const
          ).map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => setMode(m.key)}
              className={`flex-1 rounded-full px-3 py-2 font-medium sm:flex-none ${
                mode === m.key
                  ? 'bg-neutral-900 text-white'
                  : 'text-neutral-600 hover:bg-neutral-50'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {mode === 'day' ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Previous day"
              onClick={() => setDate((d) => shiftDateKey(d, -1))}
              className="h-10 w-10 shrink-0 rounded-md border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
            >
              ‹
            </button>
            <input
              type="date"
              aria-label="Return date"
              value={date}
              max={today}
              onChange={(e) => e.target.value && setDate(e.target.value)}
              className={`${inputClassName} h-10 min-w-0 flex-1 sm:flex-none`}
            />
            <button
              type="button"
              aria-label="Next day"
              disabled={date >= today}
              onClick={() => setDate((d) => shiftDateKey(d, 1))}
              className="h-10 w-10 shrink-0 rounded-md border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50 disabled:opacity-40"
            >
              ›
            </button>
            {date !== today && (
              <button
                type="button"
                onClick={() => setDate(today)}
                className="h-10 shrink-0 rounded-md px-2 text-sm font-medium text-neutral-600 hover:text-neutral-900"
              >
                Today
              </button>
            )}
          </div>
        ) : (
          <label className="flex items-center gap-2 text-sm text-neutral-600">
            Last
            <select
              value={missingDays}
              onChange={(e) =>
                setMissingDays(Number(e.target.value) as MissingDays)
              }
              className={`${inputClassName} h-10`}
            >
              {MISSING_DAY_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* Totals */}
      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        <Card className="p-3 sm:p-5">
          <p className="text-xs text-neutral-500">
            Expected
            {mode === 'missing'
              ? ` (${missingDays} days)`
              : date === today
                ? ' today'
                : ''}
          </p>
          <p className="mt-1 text-xl font-semibold text-neutral-900">
            {loading ? '…' : summary.expected}
          </p>
        </Card>
        <Card className="p-3 sm:p-5">
          <p className="text-xs text-neutral-500">Checked</p>
          <p className="mt-1 text-xl font-semibold text-emerald-600">
            {loading ? '…' : summary.checked}
          </p>
          {!loading && summary.missingItems + summary.wrongItems > 0 && (
            <p className="mt-0.5 text-[11px] text-amber-700">
              {summary.missingItems + summary.wrongItems} with issues
            </p>
          )}
          {!loading && summary.noParcel > 0 && (
            <p className="mt-0.5 text-[11px] text-neutral-400">
              {summary.noParcel} no parcel
            </p>
          )}
        </Card>
        <button
          type="button"
          onClick={() => mode === 'day' && setFilter('missing')}
          className="text-left"
        >
          <Card className="h-full p-3 sm:p-5">
            <p className="text-xs text-neutral-500">Still missing</p>
            <p
              className={`mt-1 text-xl font-semibold ${
                summary.missing > 0 ? 'text-red-600' : 'text-neutral-900'
              }`}
            >
              {loading ? '…' : summary.missing}
            </p>
            {summary.missingValueCents > 0 && (
              <p className="mt-0.5 text-[11px] text-neutral-400">
                {formatCentsAsPHP(summary.missingValueCents)}
              </p>
            )}
          </Card>
        </button>
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order, tracking, customer, item"
            aria-label="Search returned parcels"
            enterKeyHint="search"
            className={`${inputClassName} h-10 w-full`}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { key: 'all', label: 'All types' },
              { key: 'buyer_return', label: 'Buyer return' },
              { key: 'rts', label: 'Failed delivery' },
            ] as const
          ).map((k) => (
            <button
              key={k.key}
              type="button"
              aria-pressed={kind === k.key}
              onClick={() => setKind(k.key)}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap ${
                kind === k.key
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
              }`}
            >
              {k.label}{' '}
              <span className="opacity-60">
                {loading ? '' : kindCounts[k.key]}
              </span>
            </button>
          ))}
        </div>
      </div>

      {mode === 'day' && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {(
            [
              { key: 'all', label: 'All', count: summary.expected },
              { key: 'missing', label: 'Missing', count: summary.missing },
              { key: 'received', label: 'Checked', count: summary.checked },
              {
                key: 'issues',
                label: 'Issues',
                count: summary.missingItems + summary.wrongItems,
              },
            ] as const
          ).map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`rounded-full border px-3 py-1.5 text-sm font-medium ${
                filter === f.key
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
              }`}
            >
              {f.label} <span className="opacity-60">{f.count}</span>
            </button>
          ))}
        </div>
      )}

      {loading && (
        <p className="mt-6 text-sm text-neutral-400">Loading parcels…</p>
      )}

      {loadError && (
        <p className="mt-4 text-sm text-red-600">
          Couldn't load returned items: {loadError}
        </p>
      )}

      {!loading && !loadError && visible.length === 0 && (
        <p className="mt-6 text-sm text-neutral-400">
          {search.trim()
            ? `No parcels match "${search.trim()}".`
            : mode === 'missing'
              ? `Nothing missing in the last ${missingDays} days.`
              : summary.expected === 0
                ? 'No returned parcels for this day.'
                : filter === 'missing'
                  ? 'Every parcel for this day has been checked.'
                  : filter === 'issues'
                    ? 'No missing or different items for this day.'
                    : 'No parcels checked yet for this day.'}
        </p>
      )}

      <div className="mt-4 space-y-5">
        {groups.map((group) => (
          <section key={group.dateKey}>
            {(mode === 'missing' || groups.length > 1) && (
              <h3 className="mb-2 text-xs font-semibold tracking-wider text-neutral-500 uppercase">
                {formatDay(group.dateKey)} · {group.parcels.length}{' '}
                {mode === 'missing' ? 'missing' : 'parcels'}
              </h3>
            )}
            <ul className="space-y-2">
              {group.parcels.map((parcel) => (
                <ParcelRow
                  key={parcel.key}
                  parcel={parcel}
                  disabled={!checksAvailable}
                  onSaved={updateParcel}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}

const OUTCOME_LABELS: Record<ReturnedParcelOutcome, string> = {
  received: 'Received',
  missing_items: 'Missing items',
  wrong_items: 'Different items',
  no_parcel: 'No parcel expected',
}

type Panel = 'note' | 'missing' | 'wrong' | null

function ParcelRow({
  parcel,
  disabled,
  onSaved,
}: {
  parcel: ReturnedParcel
  disabled: boolean
  onSaved: (
    key: string,
    patch: Pick<ReturnedParcel, 'check'> &
      Partial<Pick<ReturnedParcel, 'items'>>,
  ) => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel>(null)
  const [noteDraft, setNoteDraft] = useState(parcel.check?.note ?? '')
  const [missingDraft, setMissingDraft] = useState<Record<number, number>>({})
  const settled = isParcelSettled(parcel)
  const outcome = parcel.check?.outcome ?? null
  const issue = isIssueOutcome(outcome)
  const matchedItems = parcel.items.filter((i) => i.orderItemId)

  async function save(change: {
    outcome?: ReturnedParcelOutcome | null
    note?: string | null
    missingItems?: { orderItemId: string; quantityMissing: number }[]
  }) {
    const previous = parcel.check
    const previousItems = parcel.items
    setSaving(true)
    setError(null)
    // Optimistic: staff tick quickly while unpacking.
    const nextItems = change.missingItems
      ? parcel.items.map((item) => {
          const m = change.missingItems?.find(
            (x) => x.orderItemId === item.orderItemId,
          )
          return m ? { ...item, missingQuantity: m.quantityMissing } : item
        })
      : undefined
    onSaved(parcel.key, {
      check: {
        outcome: change.outcome !== undefined ? change.outcome : outcome,
        note:
          change.note !== undefined
            ? change.note?.trim() || null
            : (previous?.note ?? null),
        checkedAt: previous?.checkedAt ?? null,
        checkedByName: previous?.checkedByName ?? null,
      },
      ...(nextItems ? { items: nextItems } : {}),
    })
    try {
      const saved = await setReturnedParcelCheck({
        data: { orderId: parcel.orderId, kind: parcel.kind, ...change },
      })
      onSaved(parcel.key, { check: saved })
      return true
    } catch (err) {
      onSaved(parcel.key, { check: previous, items: previousItems })
      setError(errorMessage(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  function openPanel(next: Panel) {
    setError(null)
    setNoteDraft(parcel.check?.note ?? '')
    if (next === 'missing') {
      const draft: Record<number, number> = {}
      parcel.items.forEach((item, i) => {
        if (item.orderItemId) draft[i] = item.missingQuantity
      })
      setMissingDraft(draft)
    }
    setPanel(next)
  }

  async function saveMissing() {
    const missingItems = parcel.items.flatMap((item, i) =>
      item.orderItemId
        ? [
            {
              orderItemId: item.orderItemId,
              quantityMissing: missingDraft[i] ?? 0,
            },
          ]
        : [],
    )
    if (!missingItems.some((m) => m.quantityMissing > 0)) {
      setError('Enter how many units are missing')
      return
    }
    const ok = await save({
      outcome: 'missing_items',
      missingItems,
      ...(noteDraft.trim() !== (parcel.check?.note ?? '')
        ? { note: noteDraft }
        : {}),
    })
    if (ok) setPanel(null)
  }

  async function saveWrong() {
    if (!noteDraft.trim()) {
      setError('Say what came back instead')
      return
    }
    const ok = await save({ outcome: 'wrong_items', note: noteDraft })
    if (ok) setPanel(null)
  }

  const chipClass = (active: boolean, tone: 'neutral' | 'issue') =>
    `rounded-md border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 ${
      active
        ? tone === 'issue'
          ? 'border-amber-600 bg-amber-600 text-white'
          : 'border-neutral-900 bg-neutral-900 text-white'
        : 'border-neutral-200 text-neutral-600 hover:bg-neutral-50'
    }`

  return (
    <li>
      <Card
        className={`p-3 sm:p-4 ${
          outcome === 'received'
            ? 'border-emerald-200 bg-emerald-50/40'
            : issue
              ? 'border-amber-200 bg-amber-50/40'
              : outcome === 'no_parcel'
                ? 'bg-neutral-50'
                : ''
        }`}
      >
        <div className="flex gap-3">
          <label
            className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border-2 ${
              outcome === 'received'
                ? 'border-emerald-600 bg-emerald-600 text-white'
                : 'border-neutral-300 bg-white'
            } ${disabled || saving ? 'cursor-not-allowed opacity-60' : ''}`}
          >
            <input
              type="checkbox"
              className="sr-only"
              aria-label={`Received ${parcel.orderNumber}`}
              checked={outcome === 'received'}
              disabled={disabled || saving}
              onChange={(e) => {
                setPanel(null)
                void save({ outcome: e.target.checked ? 'received' : null })
              }}
            />
            {outcome === 'received' && (
              <svg viewBox="0 0 20 20" className="h-6 w-6" aria-hidden="true">
                <path
                  d="M4 10.5l4 4 8-9"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
            {issue && (
              <span className="text-lg font-bold text-amber-600" aria-hidden>
                !
              </span>
            )}
          </label>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Link
                to="/admin/orders/$orderId"
                params={{ orderId: parcel.orderId }}
                className="font-semibold text-neutral-900 hover:underline"
              >
                {parcel.orderNumber}
              </Link>
              <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-600">
                {SOURCE_LABELS[parcel.source]}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  parcel.kind === 'rts'
                    ? 'bg-orange-50 text-orange-700'
                    : 'bg-purple-50 text-purple-700'
                }`}
              >
                {parcel.kind === 'rts' ? 'Failed delivery' : 'Buyer return'}
              </span>
              <span className="ml-auto text-sm font-medium text-neutral-900">
                {formatCentsAsPHP(parcel.valueCents)}
              </span>
            </div>

            <p className="mt-0.5 truncate text-sm text-neutral-600">
              {parcel.customerName}
            </p>

            <ul className="mt-1.5 space-y-0.5 text-sm text-neutral-800">
              {parcel.items.map((item, i) => (
                <li key={i} className="flex gap-1.5">
                  <span className="shrink-0 font-medium">{item.quantity}×</span>
                  <span className="min-w-0">
                    {item.name}
                    {item.variant && (
                      <span className="text-neutral-500">
                        {' '}
                        · {item.variant}
                      </span>
                    )}
                    {item.missingQuantity > 0 && (
                      <span className="ml-1 rounded bg-red-50 px-1 text-xs text-red-700">
                        {item.missingQuantity} recorded missing
                      </span>
                    )}
                  </span>
                </li>
              ))}
              {parcel.items.length === 0 && (
                <li className="text-neutral-400">No items on this order</li>
              )}
            </ul>

            <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs text-neutral-500 sm:grid-cols-3">
              {parcel.returnTrackingNumber && (
                <div className="min-w-0 sm:col-span-3">
                  <dt className="inline">Return tracking: </dt>
                  <dd className="inline font-mono break-all text-neutral-900 select-all">
                    {parcel.returnTrackingNumber}
                  </dd>
                  {parcel.returnCarrier && (
                    <span> ({parcel.returnCarrier})</span>
                  )}
                </div>
              )}
              <div className="min-w-0">
                <dt className="inline">
                  {parcel.returnTrackingNumber ? 'Original: ' : 'Tracking: '}
                </dt>
                <dd className="inline font-mono break-all text-neutral-700 select-all">
                  {parcel.trackingNumber ?? '—'}
                </dd>
                {parcel.carrier && parcel.trackingNumber && (
                  <span> ({parcel.carrier})</span>
                )}
                {parcel.kind === 'buyer_return' &&
                  parcel.trackingNumber &&
                  !parcel.returnTrackingNumber && <span> · outbound</span>}
              </div>
              <div className="min-w-0 truncate">
                <dt className="inline">Reason: </dt>
                <dd className="inline text-neutral-700">{parcel.reason}</dd>
              </div>
              <div>
                <dt className="inline">
                  {parcel.kind === 'rts' ? 'Marked failed: ' : 'Completed: '}
                </dt>
                <dd className="inline text-neutral-700">
                  {formatTime(parcel.returnedAt)}
                </dd>
              </div>
            </dl>

            {settled && parcel.check?.checkedAt && (
              <p
                className={`mt-1.5 text-xs ${
                  issue ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {OUTCOME_LABELS[outcome ?? 'received']}
                {parcel.check.checkedByName
                  ? ` by ${parcel.check.checkedByName}`
                  : ''}{' '}
                · {formatTime(parcel.check.checkedAt)}
              </p>
            )}

            {panel === null && parcel.check?.note && (
              <p className="mt-1.5 rounded bg-amber-50 px-2 py-1 text-sm whitespace-pre-wrap text-amber-900">
                {parcel.check.note}
              </p>
            )}

            {panel === 'note' && (
              <div className="mt-2">
                <textarea
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  maxLength={1000}
                  rows={2}
                  placeholder="e.g. box torn, courier says still in transit"
                  aria-label={`Note for ${parcel.orderNumber}`}
                  className={`${inputClassName} w-full`}
                  autoFocus
                />
                <PanelButtons
                  saving={saving}
                  label="Save note"
                  onSave={async () => {
                    const ok = await save({ note: noteDraft })
                    if (ok) setPanel(null)
                  }}
                  onCancel={() => setPanel(null)}
                />
              </div>
            )}

            {panel === 'missing' && (
              <div className="mt-2 rounded-lg border border-amber-200 bg-white p-2.5">
                <p className="text-xs font-medium text-neutral-700">
                  How many of each are missing from the parcel?
                </p>
                <ul className="mt-2 space-y-2">
                  {parcel.items.map((item, i) => (
                    <li
                      key={i}
                      className="flex items-center justify-between gap-2 text-sm"
                    >
                      <span className="min-w-0 text-neutral-800">
                        {item.name}
                        {item.variant && (
                          <span className="text-neutral-500">
                            {' '}
                            · {item.variant}
                          </span>
                        )}
                      </span>
                      {item.orderItemId ? (
                        <span className="flex shrink-0 items-center gap-1">
                          <input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={item.quantity}
                            aria-label={`Missing ${item.name}${
                              item.variant ? ` ${item.variant}` : ''
                            }`}
                            value={missingDraft[i] ?? 0}
                            onChange={(e) => {
                              const n = Math.max(
                                0,
                                Math.min(
                                  item.quantity,
                                  Math.floor(Number(e.target.value) || 0),
                                ),
                              )
                              setMissingDraft((d) => ({ ...d, [i]: n }))
                            }}
                            className={`${inputClassName} h-10 w-16 text-center`}
                          />
                          <span className="text-xs text-neutral-500">
                            of {item.quantity}
                          </span>
                        </span>
                      ) : (
                        <span className="shrink-0 text-xs text-neutral-400">
                          Open the order
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                <textarea
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  maxLength={1000}
                  rows={2}
                  placeholder="Note (optional)"
                  aria-label={`Note for ${parcel.orderNumber}`}
                  className={`${inputClassName} mt-2 w-full`}
                />
                <PanelButtons
                  saving={saving}
                  label="Save missing items"
                  onSave={() => void saveMissing()}
                  onCancel={() => setPanel(null)}
                />
              </div>
            )}

            {panel === 'wrong' && (
              <div className="mt-2 rounded-lg border border-amber-200 bg-white p-2.5">
                <textarea
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  maxLength={1000}
                  rows={2}
                  placeholder="What came back instead? e.g. black M, not white L"
                  aria-label={`What came back instead for ${parcel.orderNumber}`}
                  className={`${inputClassName} w-full`}
                  autoFocus
                />
                <PanelButtons
                  saving={saving}
                  label="Save different items"
                  onSave={() => void saveWrong()}
                  onCancel={() => setPanel(null)}
                />
              </div>
            )}

            {panel === null && (
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={disabled || saving || matchedItems.length === 0}
                  aria-pressed={outcome === 'missing_items'}
                  title={
                    matchedItems.length === 0
                      ? 'No matched order lines: record it on the order page'
                      : 'Parcel arrived with some units missing'
                  }
                  onClick={() => openPanel('missing')}
                  className={chipClass(outcome === 'missing_items', 'issue')}
                >
                  Missing items
                </button>
                <button
                  type="button"
                  disabled={disabled || saving}
                  aria-pressed={outcome === 'wrong_items'}
                  title="Parcel arrived with different items than were sold"
                  onClick={() => openPanel('wrong')}
                  className={chipClass(outcome === 'wrong_items', 'issue')}
                >
                  Different items
                </button>
                {parcel.kind === 'buyer_return' && (
                  <button
                    type="button"
                    disabled={disabled || saving}
                    aria-pressed={outcome === 'no_parcel'}
                    title="Refund-only: the buyer never shipped anything back"
                    onClick={() =>
                      void save({
                        outcome: outcome === 'no_parcel' ? null : 'no_parcel',
                      })
                    }
                    className={chipClass(outcome === 'no_parcel', 'neutral')}
                  >
                    No parcel (refund only)
                  </button>
                )}
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => openPanel('note')}
                  className={chipClass(false, 'neutral')}
                >
                  {parcel.check?.note ? 'Edit note' : 'Add note'}
                </button>
                {issue && (
                  <button
                    type="button"
                    disabled={disabled || saving}
                    onClick={() => void save({ outcome: null })}
                    className="px-1 text-xs font-medium text-neutral-500 underline-offset-2 hover:underline disabled:opacity-50"
                  >
                    Undo
                  </button>
                )}
              </div>
            )}

            {error && <p className="mt-1.5 text-xs text-red-600">{error}</p>}
          </div>
        </div>
      </Card>
    </li>
  )
}

function PanelButtons({
  saving,
  label,
  onSave,
  onCancel,
}: {
  saving: boolean
  label: string
  onSave: () => void
  onCancel: () => void
}) {
  return (
    <div className="mt-1.5 flex gap-2">
      <button
        type="button"
        disabled={saving}
        onClick={onSave}
        className="rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {label}
      </button>
      <button
        type="button"
        onClick={onCancel}
        className="rounded-md px-3 py-2 text-sm font-medium text-neutral-600"
      >
        Cancel
      </button>
    </div>
  )
}
