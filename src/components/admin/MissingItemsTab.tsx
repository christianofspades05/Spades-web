import { useCallback, useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  getMissingItemsAnalytics,
  listPendingRestockOrders,
  setMissingItemReported,
} from '#/server/admin/missing-items'
import type {
  MissingItemsAnalytics,
  PendingRestockOrder,
  MissingItemsBreakdownRow,
  MissingItemsOrderLine,
} from '#/server/admin/missing-items'
import {
  MISSING_ITEMS_REPORTED_FILTERS,
  RETURN_ISSUE_FILTERS,
} from '#/lib/validation/admin/missing-items'
import type {
  MissingItemsReportedFilter,
  ReturnIssueFilter,
} from '#/lib/validation/admin/missing-items'
import { missingItemLabel } from '#/lib/admin/missing-items'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import { resolveDateRange } from '#/lib/utils/date-range'
import type { DateRangePreset } from '#/lib/utils/date-range'
import { Card } from '#/components/admin/Card'
import { Badge } from '#/components/admin/Badge'
import { DateRangePicker } from '#/components/admin/DateRangePicker'
import {
  tableCellClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'
import type { OrderSource } from '#/types/entities'

const SOURCE_LABELS: Record<OrderSource, string> = {
  storefront: 'Online Store',
  admin: 'Admin (manual)',
  tiktok_shop: 'TikTok Shop',
  shopee: 'Shopee',
  lazada: 'Lazada',
}

const REPORTED_FILTER_LABELS: Record<MissingItemsReportedFilter, string> = {
  all: 'Any',
  not_reported: 'Not reported yet',
  reported: 'Reported',
}

const ISSUE_FILTER_LABELS: Record<ReturnIssueFilter, string> = {
  all: 'All issues',
  missing: 'Missing',
  different: 'Different item',
}

export interface MissingItemsTabSearch {
  range: DateRangePreset
  from?: string
  to?: string
  reported: MissingItemsReportedFilter
  issue: ReturnIssueFilter
}

type Data = MissingItemsAnalytics & { pendingRestock: PendingRestockOrder[] }

/**
 * Returns Management > Missing & Different: units missing from returned
 * parcels (failed deliveries and buyer returns) and items that came back as
 * something else, with whether each missing unit was reported.
 */
export function MissingItemsTab({
  search,
  channel,
  onSearchChange,
}: {
  search: MissingItemsTabSearch
  channel: OrderSource | undefined
  onSearchChange: (patch: Partial<MissingItemsTabSearch>) => void
}) {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const resolved = resolveDateRange(search.range, {
    from: search.from,
    to: search.to,
  })

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [analytics, pendingRestock] = await Promise.all([
        getMissingItemsAnalytics({
          data: {
            from: resolved.from,
            to: resolved.to,
            reported: search.reported,
            issue: search.issue,
          },
        }),
        listPendingRestockOrders(),
      ])
      setData({ ...analytics, pendingRestock })
    } catch (e) {
      setError(getErrorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [resolved.from, resolved.to, search.reported, search.issue])

  useEffect(() => {
    void load()
  }, [load])

  async function toggle(line: MissingItemsOrderLine) {
    setBusyId(line.id)
    setError(null)
    try {
      await setMissingItemReported({
        data: { id: line.id, reported: !line.reported },
      })
      await load()
    } catch (e) {
      setError(getErrorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  const orders = (data?.orders ?? []).filter(
    (o) => !channel || o.source === channel,
  )
  const pending = (data?.pendingRestock ?? []).filter(
    (o) => !channel || o.source === channel,
  )
  const byChannel = (data?.byChannel ?? []).filter(
    (r) => !channel || r.key === channel,
  )
  // With a channel picked, the totals come from that channel's row.
  const summary = data?.summary
  const channelRow = channel ? byChannel[0] : undefined

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-sm text-neutral-600">
          Returned parcels with items <strong>missing</strong> or a{' '}
          <strong>different item</strong> inside, from failed deliveries and
          buyer returns. Mark missing items once reported to the courier or
          platform.
        </p>
        <DateRangePicker
          preset={search.range}
          from={resolved.from}
          to={resolved.to}
          onChange={(preset, custom) =>
            onSearchChange({
              range: preset,
              from: custom?.from,
              to: custom?.to,
            })
          }
        />
      </div>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      {!data || !summary ? (
        <Card className="p-6 text-center text-sm text-neutral-500">
          {loading ? 'Loading…' : 'Could not load.'}
        </Card>
      ) : (
        <>
          <div
            className={`grid grid-cols-2 gap-3 lg:grid-cols-4 ${loading ? 'opacity-60' : ''}`}
          >
            {channelRow || channel ? (
              <>
                <Stat
                  label="Missing units"
                  value={String(
                    (channelRow?.units ?? 0) -
                      (channelRow?.differentUnits ?? 0),
                  )}
                />
                <Stat
                  label="Different item"
                  value={String(channelRow?.differentUnits ?? 0)}
                />
                <Stat
                  label="Value at item price"
                  value={formatCentsAsPHP(channelRow?.valueCents ?? 0)}
                />
                <Stat
                  label="Orders affected"
                  value={String(channelRow?.orders ?? 0)}
                />
              </>
            ) : (
              <>
                <Stat
                  label="Missing units"
                  value={String(summary.missingUnits)}
                  hint={`${formatCentsAsPHP(summary.missingValueCents)} · ${summary.missingOrders} order${summary.missingOrders === 1 ? '' : 's'}`}
                />
                <Stat
                  label="Different item"
                  value={String(summary.differentUnits)}
                  hint={`${formatCentsAsPHP(summary.differentValueCents)} · ${summary.differentOrders} order${summary.differentOrders === 1 ? '' : 's'}`}
                />
                <Stat
                  label="Not reported yet"
                  value={String(summary.notReportedUnits)}
                  hint="missing units"
                />
                <Stat
                  label="Reported"
                  value={String(summary.reportedUnits)}
                  hint="missing units"
                />
              </>
            )}
          </div>

          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
            <BreakdownTable
              title="By channel"
              rows={byChannel}
              label={(k) => SOURCE_LABELS[k as OrderSource]}
            />
            <BreakdownTable
              title="By courier"
              rows={channel ? [] : data.byCourier}
              label={(k) => k}
            />
          </div>

          <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-wide text-neutral-500 uppercase">
              Orders
            </h2>
            <div className="flex flex-wrap gap-2">
              <Segmented
                options={RETURN_ISSUE_FILTERS}
                labels={ISSUE_FILTER_LABELS}
                value={search.issue}
                onChange={(issue) => onSearchChange({ issue })}
              />
              <Segmented
                options={MISSING_ITEMS_REPORTED_FILTERS}
                labels={REPORTED_FILTER_LABELS}
                value={search.reported}
                onChange={(reported) => onSearchChange({ reported })}
              />
            </div>
          </div>

          {orders.length === 0 ? (
            <Card className="p-6 text-center text-sm text-neutral-500">
              Nothing in this range. Mark items Missing or Different on Returned
              Items as parcels are unpacked.
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {orders.map((o) => (
                <Card key={o.orderId} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link
                        to="/admin/orders/$orderId"
                        params={{ orderId: o.orderId }}
                        className="font-semibold text-neutral-900 underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-700"
                      >
                        {o.orderNumber}
                      </Link>
                      <p className="text-xs text-neutral-500">
                        {SOURCE_LABELS[o.source]} · {o.courier} · Recorded{' '}
                        {new Date(o.recordedAt).toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-semibold text-neutral-900">
                        {formatCentsAsPHP(o.valueCents)}
                      </p>
                      {o.hasMissing ? (
                        <Badge tone={o.allReported ? 'success' : 'warning'}>
                          {o.allReported ? 'All reported' : 'Needs reporting'}
                        </Badge>
                      ) : (
                        <Badge tone="warning">Different item</Badge>
                      )}
                    </div>
                  </div>
                  <ul className="mt-2 flex flex-col divide-y divide-neutral-100">
                    {o.lines.map((line) => (
                      <LineRow
                        key={line.id}
                        line={line}
                        busy={busyId === line.id}
                        onToggle={() => toggle(line)}
                      />
                    ))}
                  </ul>
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      {/* Action list for held stock: below the analytics so those stay on top. */}
      <div className="mt-8">
        <PendingRestockList orders={pending} />
      </div>
    </div>
  )
}

function Segmented<T extends string>({
  options,
  labels,
  value,
  onChange,
}: {
  options: readonly T[]
  labels: Record<T, string>
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div className="flex flex-wrap gap-1 rounded-lg border border-neutral-200 bg-white p-1">
      {options.map((f) => (
        <button
          key={f}
          type="button"
          aria-pressed={value === f}
          onClick={() => onChange(f)}
          className={`rounded-md px-3 py-1.5 text-sm font-medium ${
            value === f
              ? 'bg-neutral-900 text-white'
              : 'text-neutral-600 hover:bg-neutral-100'
          }`}
        >
          {labels[f]}
        </button>
      ))}
    </div>
  )
}

function Stat({
  label,
  value,
  hint,
}: {
  label: string
  value: string
  hint?: string
}) {
  return (
    <Card className="p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
        {label}
      </p>
      <p className="mt-1 text-2xl font-semibold text-neutral-900">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-neutral-500">{hint}</p>}
    </Card>
  )
}

function BreakdownTable({
  title,
  rows,
  label,
}: {
  title: string
  rows: MissingItemsBreakdownRow[]
  label: (key: string) => string
}) {
  return (
    <div className="min-w-0">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
        {title}
      </h2>
      <div className={tableWrapperClassName}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[320px]">
            <thead>
              <tr>
                <th className={tableHeadClassName}>{title.split(' ').pop()}</th>
                <th className={`${tableHeadClassName} text-right`}>Missing</th>
                <th className={`${tableHeadClassName} text-right`}>
                  Different
                </th>
                <th className={`${tableHeadClassName} text-right`}>Value</th>
                <th className={`${tableHeadClassName} text-right`}>Orders</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className={`${tableCellClassName} text-neutral-500`}
                  >
                    Nothing recorded in this range.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.key} className={tableRowClassName}>
                    <td className={tableCellClassName}>{label(r.key)}</td>
                    <td className={`${tableCellClassName} text-right`}>
                      {r.units - r.differentUnits}
                    </td>
                    <td className={`${tableCellClassName} text-right`}>
                      {r.differentUnits}
                    </td>
                    <td className={`${tableCellClassName} text-right`}>
                      {formatCentsAsPHP(r.valueCents)}
                    </td>
                    <td className={`${tableCellClassName} text-right`}>
                      {r.orders}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

function LineRow({
  line,
  busy,
  onToggle,
}: {
  line: MissingItemsOrderLine
  busy: boolean
  onToggle: () => void
}) {
  const different = line.issue === 'different'
  return (
    <li className="flex flex-col gap-1.5 py-2 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-neutral-900">{line.product}</p>
          <p className="text-neutral-500">
            {line.variantLabel && `${line.variantLabel} · `}
            {formatCentsAsPHP(line.unitPriceCents)} each
          </p>
        </div>
        {different ? (
          <Badge tone="warning">Different item: {line.quantityMissing}</Badge>
        ) : (
          <Badge tone={line.reported ? 'info' : 'critical'}>
            {missingItemLabel(line.quantityMissing, line.reported)}
          </Badge>
        )}
      </div>
      {line.note && (
        <p className="break-words text-neutral-600">
          {different ? 'Came back instead: ' : 'Note: '}
          {line.note}
        </p>
      )}
      {different ? (
        <p className="text-xs text-neutral-500">
          Checked on Returned Items
          {line.reportedByName && ` by ${line.reportedByName}`}. Appeal on the
          platform with this note.
        </p>
      ) : (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-xs font-medium text-neutral-700">
          <input
            type="checkbox"
            checked={line.reported}
            disabled={busy}
            onChange={onToggle}
            className="h-4 w-4 rounded border-neutral-300"
          />
          Reported to courier / platform
          {line.reported && line.reportedAt && (
            <span className="font-normal text-neutral-500">
              {new Date(line.reportedAt).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
              })}
              {line.reportedByName && ` by ${line.reportedByName}`}
            </span>
          )}
        </label>
      )}
    </li>
  )
}

/** TikTok/Shopee parcels cancelled after packing/shipping whose stock is
 *  held until staff open them (migration 0161). */
function PendingRestockList({ orders }: { orders: PendingRestockOrder[] }) {
  if (orders.length === 0) return null
  const units = orders.reduce((sum, o) => sum + o.units, 0)
  return (
    <Card className="mb-6 border-amber-300 bg-amber-50 p-4">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-amber-800">
        Cancelled parcels to open — {orders.length} order
        {orders.length === 1 ? '' : 's'}, {units} unit{units === 1 ? '' : 's'}{' '}
        on hold
      </h2>
      <p className="mt-1 text-xs text-amber-900">
        The platform cancelled these after they were packed or shipped, so their
        stock was not added back. Open each parcel (or wait for the courier to
        return it), then confirm on the order page to add the items back to
        stock.
      </p>
      <ul className="mt-3 flex flex-col divide-y divide-amber-200">
        {orders.map((o) => (
          <li key={o.id} className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <Link
                to="/admin/orders/$orderId"
                params={{ orderId: o.id }}
                className="text-sm font-semibold text-neutral-900 underline"
              >
                {o.orderNumber}
              </Link>
              <span className="text-xs text-neutral-600">
                {SOURCE_LABELS[o.source]} · on hold since{' '}
                {new Date(o.pendingSince).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                })}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-neutral-700">
              {o.items.join(', ')}
            </p>
          </li>
        ))}
      </ul>
    </Card>
  )
}
