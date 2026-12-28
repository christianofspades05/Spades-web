import { useState } from 'react'
import { z } from 'zod'
import {
  createFileRoute,
  Link,
  useNavigate,
  useRouter,
} from '@tanstack/react-router'
import {
  getMissingItemsAnalytics,
  listPendingRestockOrders,
  setMissingItemReported,
} from '#/server/admin/missing-items'
import type {
  PendingRestockOrder,
  MissingItemsBreakdownRow,
  MissingItemsOrderLine,
} from '#/server/admin/missing-items'
import { MISSING_ITEMS_REPORTED_FILTERS } from '#/lib/validation/admin/missing-items'
import { missingItemLabel } from '#/lib/admin/missing-items'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import { DATE_RANGE_PRESETS, resolveDateRange } from '#/lib/utils/date-range'
import type { DateRangePreset } from '#/lib/utils/date-range'
import { Card } from '#/components/admin/Card'
import { Badge } from '#/components/admin/Badge'
import { PageHeader } from '#/components/admin/PageHeader'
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

const REPORTED_FILTER_LABELS: Record<
  (typeof MISSING_ITEMS_REPORTED_FILTERS)[number],
  string
> = {
  all: 'All',
  not_reported: 'Not reported yet',
  reported: 'Reported',
}

export const Route = createFileRoute('/admin/missing-items/')({
  validateSearch: z.object({
    range: z.enum(DATE_RANGE_PRESETS).catch('last_30_days'),
    from: z.string().optional(),
    to: z.string().optional(),
    reported: z.enum(MISSING_ITEMS_REPORTED_FILTERS).catch('all'),
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ deps }) => {
    const resolved = resolveDateRange(deps.range, {
      from: deps.from,
      to: deps.to,
    })
    const [analytics, pendingRestock] = await Promise.all([
      getMissingItemsAnalytics({
        data: { ...resolved, reported: deps.reported },
      }),
      listPendingRestockOrders(),
    ])
    return { ...analytics, pendingRestock }
  },
  component: MissingItemsPage,
})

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
                <th className={`${tableHeadClassName} text-right`}>Units</th>
                <th className={`${tableHeadClassName} text-right`}>Value</th>
                <th className={`${tableHeadClassName} text-right`}>Orders</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={4}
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
                      {r.units}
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
        <Badge tone={line.reported ? 'info' : 'critical'}>
          {missingItemLabel(line.quantityMissing, line.reported)}
        </Badge>
      </div>
      {line.note && (
        <p className="break-words text-neutral-600">Note: {line.note}</p>
      )}
      <label className="flex w-fit cursor-pointer items-center gap-2 text-xs font-medium text-neutral-700">
        <input
          type="checkbox"
          checked={line.reported}
          disabled={busy}
          onChange={onToggle}
          className="h-4 w-4 rounded border-neutral-300"
        />
        Reported to courier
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

function MissingItemsPage() {
  const data = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const router = useRouter()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const resolved = resolveDateRange(search.range, {
    from: search.from,
    to: search.to,
  })

  function handleRangeChange(
    preset: DateRangePreset,
    custom?: { from: string; to: string },
  ) {
    navigate({
      search: (prev) => ({
        ...prev,
        range: preset,
        from: custom?.from,
        to: custom?.to,
      }),
    })
  }

  async function toggle(line: MissingItemsOrderLine) {
    setBusyId(line.id)
    setError(null)
    try {
      await setMissingItemReported({
        data: { id: line.id, reported: !line.reported },
      })
      await router.invalidate()
    } catch (e) {
      setError(getErrorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  const { summary } = data

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="Missing Items"
        subtitle="Units missing from parcels the courier returned (failed deliveries), and whether each was reported."
        action={
          <DateRangePicker
            preset={search.range}
            from={resolved.from}
            to={resolved.to}
            onChange={handleRangeChange}
          />
        }
      />

      <PendingRestockList orders={data.pendingRestock} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Missing units"
          value={String(summary.units)}
          hint={`${summary.orders} order${summary.orders === 1 ? '' : 's'} affected`}
        />
        <Stat
          label="Value at item price"
          value={formatCentsAsPHP(summary.valueCents)}
        />
        <Stat
          label="Not reported yet"
          value={String(summary.notReportedLines)}
          hint={`${summary.notReportedUnits} unit${summary.notReportedUnits === 1 ? '' : 's'}`}
        />
        <Stat
          label="Reported"
          value={String(summary.reportedLines)}
          hint={`${summary.reportedUnits} unit${summary.reportedUnits === 1 ? '' : 's'}`}
        />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <BreakdownTable
          title="By channel"
          rows={data.byChannel}
          label={(k) => SOURCE_LABELS[k as OrderSource]}
        />
        <BreakdownTable
          title="By courier"
          rows={data.byCourier}
          label={(k) => k}
        />
      </div>

      <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
          Orders with missing items
        </h2>
        <div className="flex flex-wrap gap-1 rounded-lg border border-neutral-200 bg-white p-1">
          {MISSING_ITEMS_REPORTED_FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              onClick={() =>
                navigate({ search: (prev) => ({ ...prev, reported: f }) })
              }
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                search.reported === f
                  ? 'bg-neutral-900 text-white'
                  : 'text-neutral-600 hover:bg-neutral-100'
              }`}
            >
              {REPORTED_FILTER_LABELS[f]}
            </button>
          ))}
        </div>
      </div>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      {data.orders.length === 0 ? (
        <Card className="p-6 text-center text-sm text-neutral-500">
          No missing items{' '}
          {search.reported === 'all'
            ? 'recorded'
            : search.reported === 'reported'
              ? 'fully reported'
              : 'waiting to be reported'}{' '}
          in this range. Record them on the order page, or tick which items came
          back when cancelling as “Failed delivery”.
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {data.orders.map((o) => (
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
                    {o.units} missing · {formatCentsAsPHP(o.valueCents)}
                  </p>
                  <Badge tone={o.allReported ? 'success' : 'warning'}>
                    {o.allReported ? 'All reported' : 'Needs reporting'}
                  </Badge>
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
    </div>
  )
}
