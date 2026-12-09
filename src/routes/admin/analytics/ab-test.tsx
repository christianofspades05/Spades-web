import { useState } from 'react'
import { z } from 'zod'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import {
  getAbCardSizesReport,
  setAbCardSizesKilled,
} from '#/server/admin/ab-card-sizes'
import type { AbCardSizesRow } from '#/server/admin/ab-card-sizes'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { Card } from '#/components/admin/Card'
import { PageHeader } from '#/components/admin/PageHeader'
import {
  tableCellClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'

export const Route = createFileRoute('/admin/analytics/ab-test')({
  validateSearch: z.object({
    throughNow: z.coerce.boolean().optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) =>
    getAbCardSizesReport({ data: { throughNow: deps.throughNow ?? false } }),
  component: AbTestPage,
})

const MANILA_DATE = new Intl.DateTimeFormat('en-PH', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'Asia/Manila',
})

const pct = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)}%`)

interface MetricDef {
  label: string
  hint: string
  value: (r: AbCardSizesRow) => string
  /** For the "B vs A" column; null = no comparison. */
  num?: (r: AbCardSizesRow) => number | null
}

const METRICS: MetricDef[] = [
  {
    label: 'Visitors',
    hint: 'Unique visitors in each group',
    value: (r) => r.visitors.toLocaleString('en-PH'),
  },
  {
    label: 'Product views per visitor',
    hint: 'Product pages opened ÷ visitors',
    value: (r) => r.productViewsPerVisitor?.toFixed(2) ?? '—',
    num: (r) => r.productViewsPerVisitor,
  },
  {
    label: 'Add-to-cart rate',
    hint: 'Visitors who added anything to cart',
    value: (r) => pct(r.addToCartRatePct),
    num: (r) => r.addToCartRatePct,
  },
  {
    label: 'Checkout starts',
    hint: 'Visitors who reached checkout',
    value: (r) =>
      `${r.checkoutStarts.toLocaleString('en-PH')} (${pct(r.checkoutStartRatePct)})`,
    num: (r) => r.checkoutStartRatePct,
  },
  {
    label: 'Orders per visitor',
    hint: 'Orders placed ÷ visitors (cancelled/failed excluded)',
    value: (r) => `${pct(r.ordersPerVisitorPct)} · ${r.orders} orders`,
    num: (r) => r.ordersPerVisitorPct,
  },
  {
    label: 'Average order value',
    hint: 'Order total ÷ orders',
    value: (r) => (r.aovCents === null ? '—' : formatCentsAsPHP(r.aovCents)),
    num: (r) => r.aovCents,
  },
  {
    label: 'Used My size filter',
    hint: 'Visitors who picked a size (B only)',
    value: (r) => r.sizeFilterVisitors.toLocaleString('en-PH'),
  },
  {
    label: 'Size chip taps',
    hint: 'Taps on a size under a product card (B only)',
    value: (r) => r.sizeChipClicks.toLocaleString('en-PH'),
  },
]

function lift(a: number | null, b: number | null): string {
  if (a === null || b === null || a === 0) return '—'
  const change = ((b - a) / a) * 100
  return `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`
}

function AbTestPage() {
  const report = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const a = report.rows.find((r) => r.variant === 'A')!
  const b = report.rows.find((r) => r.variant === 'B')!
  const started = Date.now() >= new Date(report.launchIso).getTime()
  const totalVisitors = a.visitors + b.visitors

  async function toggleKill() {
    const killing = !report.killed
    if (
      killing &&
      !window.confirm(
        'Turn the test off? Every shopper goes back to the current cards (A) within about a minute.',
      )
    ) {
      return
    }
    setSaving(true)
    setError(null)
    try {
      await setAbCardSizesKilled({ data: { killed: killing } })
      await router.invalidate()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="A/B test: sizes on product cards"
        subtitle="A = current cards. B = in-stock sizes under the price + My size filter. Visitors are split 50/50 and stay in their group."
      />

      <Card className="mt-6 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="text-sm text-neutral-700">
            <p>
              <span className="font-semibold">
                {report.killed
                  ? 'Off — everyone sees A'
                  : started
                    ? 'Running'
                    : 'Scheduled'}
              </span>
              {' · '}
              Starts {MANILA_DATE.format(new Date(report.launchIso))}, planned
              14 days to {MANILA_DATE.format(new Date(report.plannedEndIso))}
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              {report.killed && report.killedAt
                ? `Turned off ${MANILA_DATE.format(new Date(report.killedAt))}. `
                : ''}
              Staff can preview B on their own browser with ?ff=card_sizes
              (clear with ?ff=off).
            </p>
          </div>
          <button
            type="button"
            onClick={toggleKill}
            disabled={saving}
            className={`rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50 ${
              report.killed
                ? 'bg-neutral-900 text-white hover:bg-neutral-800'
                : 'border border-red-300 text-red-700 hover:bg-red-50'
            }`}
          >
            {saving
              ? 'Saving…'
              : report.killed
                ? 'Turn the test back on'
                : 'Kill switch: show everyone A'}
          </button>
        </div>
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      </Card>

      <Card className="mt-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-neutral-600">
            {MANILA_DATE.format(new Date(report.fromIso))} –{' '}
            {MANILA_DATE.format(new Date(report.toIso))}
            {totalVisitors > 0 &&
              ` · split ${((a.visitors / totalVisitors) * 100).toFixed(0)}% / ${((b.visitors / totalVisitors) * 100).toFixed(0)}%`}
          </p>
          <label className="flex items-center gap-2 text-xs text-neutral-600">
            <input
              type="checkbox"
              checked={search.throughNow ?? false}
              onChange={(e) =>
                navigate({
                  search: { throughNow: e.target.checked || undefined },
                })
              }
            />
            Include days after the planned 14
          </label>
        </div>

        <div className={`${tableWrapperClassName} mt-4`}>
          {!started ? (
            <p className="p-4 text-sm text-neutral-500">
              The test hasn't started yet. Numbers appear here from launch day.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className={tableHeadClassName}>Metric</th>
                    <th className={`${tableHeadClassName} text-right`}>
                      A (current)
                    </th>
                    <th className={`${tableHeadClassName} text-right`}>
                      B (sizes)
                    </th>
                    <th className={`${tableHeadClassName} text-right`}>
                      B vs A
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {METRICS.map((m) => (
                    <tr key={m.label} className={tableRowClassName}>
                      <td className={tableCellClassName}>
                        <p className="font-medium text-neutral-900">
                          {m.label}
                        </p>
                        <p className="text-xs text-neutral-500">{m.hint}</p>
                      </td>
                      <td className={`${tableCellClassName} text-right`}>
                        {m.value(a)}
                      </td>
                      <td className={`${tableCellClassName} text-right`}>
                        {m.value(b)}
                      </td>
                      <td className={`${tableCellClassName} text-right`}>
                        {m.num ? lift(m.num(a), m.num(b)) : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <p className="mt-3 text-xs text-neutral-500">
          Small differences in the first days are mostly noise. Wait for the
          full 14 days, and for at least a few hundred orders, before picking a
          winner.
        </p>
      </Card>
    </div>
  )
}
