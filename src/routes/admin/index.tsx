import { useEffect, useState } from 'react'
import { z } from 'zod'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
  getCustomerEconomics,
  getDashboardAnalytics,
  getLiveViewerCount,
  getWebsiteCustomerTrend,
} from '#/server/admin/dashboard'
import type {
  CustomerEconomicsResult,
  WebsiteCustomerTrendResult,
} from '#/server/admin/dashboard'
import {
  getCancellationHighlights,
  getConversionRateByCountry,
  getSalesByChannel,
  getSalesByCustomerType,
} from '#/server/admin/analytics'
import type { CancellationHighlightsResult } from '#/server/admin/analytics'
import { formatCentsAsPHP } from '#/lib/utils/money'
import {
  DATE_RANGE_PRESETS,
  percentChange,
  previousPeriod,
  resolveDateRange,
} from '#/lib/utils/date-range'
import type { DateRangePreset } from '#/lib/utils/date-range'
import {
  STOREFRONT_BRAND_LABELS,
  STOREFRONT_BRANDS,
} from '#/lib/validation/admin/storefront-sections'
import type { OrderSource } from '#/types/entities'
import { useVisibleInterval } from '#/lib/hooks/useVisibleInterval'
import { Card } from '#/components/admin/Card'
import { PageHeader } from '#/components/admin/PageHeader'
import { DeliveryProblemsNotice } from '#/components/admin/DeliveryProblemsNotice'
import { PendingFitsNotice } from '#/components/admin/PendingFitsNotice'
import { DateRangePicker } from '#/components/admin/DateRangePicker'
import { FilterDropdown } from '#/components/admin/FilterDropdown'
import { DonutChart } from '#/components/admin/DonutChart'
import {
  tableCellClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'
import {
  MetricSparkline,
  TrendLineChart,
} from '#/components/admin/DashboardTrendChart'

const SALES_COLOR = '#2c6ecb'
const ORDERS_COLOR = '#16a34a'
const VISITORS_COLOR = '#ea580c'
const CONVERSION_COLOR = '#7c3aed'
const AOV_COLOR = '#0d9488'

const SOURCE_LABELS: Record<OrderSource, string> = {
  storefront: 'Online Store',
  admin: 'Admin (manual)',
  tiktok_shop: 'TikTok Shop',
  shopee: 'Shopee',
  lazada: 'Lazada',
}

const CHANNEL_COLORS: Record<OrderSource, string> = {
  storefront: '#171717',
  tiktok_shop: '#34d399',
  shopee: '#fb923c',
  lazada: '#8b5cf6',
  admin: '#94a3b8',
}

const CUSTOMER_TYPE_COLORS = {
  firstTime: '#f59e0b',
  repeat: '#0ea5e9',
}

const PAYMENT_METHOD_COLORS = {
  cod: '#171717',
  online: '#2c6ecb',
}

const BRAND_OPTIONS = STOREFRONT_BRANDS.map((brand) => ({
  value: brand,
  label: STOREFRONT_BRAND_LABELS[brand],
}))

// Matches CHANNEL_OPTIONS in routes/admin/orders/index.tsx — orders.source
// values, not stored/shared centrally there either.
const CHANNEL_VALUES = [
  'storefront',
  'tiktok_shop',
  'shopee',
  'lazada',
] as const satisfies readonly OrderSource[]
const CHANNEL_OPTIONS = [
  { value: 'storefront', label: 'Online Store' },
  { value: 'tiktok_shop', label: 'TikTok Shop' },
  { value: 'shopee', label: 'Shopee' },
  { value: 'lazada', label: 'Lazada' },
] as const

// 30s is plenty for a 5-minute window and halves admin-side invocations.
const LIVE_POLL_MS = 30_000

/** Polls getLiveViewerCount on an interval — no React Query in this repo, so this is a plain hook. */
function useLiveViewerCount(brand: string | undefined) {
  const [count, setCount] = useState<number | null>(null)

  function poll() {
    void getLiveViewerCount({ data: { brand } }).then((r) => setCount(r.count))
  }

  useEffect(poll, [brand])
  useVisibleInterval(poll, LIVE_POLL_MS)

  return count
}

/** Brand-only, like useCustomerEconomics — the trend is all-time. */
function useWebsiteCustomerTrend(brand: string | undefined) {
  const [result, setResult] = useState<WebsiteCustomerTrendResult | null>(null)

  useEffect(() => {
    let cancelled = false
    getWebsiteCustomerTrend({ data: { brand } }).then((r) => {
      if (!cancelled) setResult(r)
    })
    return () => {
      cancelled = true
    }
  }, [brand])

  return result
}

const MONTH_LABEL = new Intl.DateTimeFormat('en-PH', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

function formatMonthKey(key: string): string {
  return MONTH_LABEL.format(new Date(`${key}-01T00:00:00Z`))
}

function WebsiteCustomerTrendCard({
  trend,
}: {
  trend: WebsiteCustomerTrendResult | null
}) {
  const rows = trend ? [...trend.rows].reverse() : null
  return (
    <Card className="mt-4 p-6">
      <h2 className="text-sm font-semibold text-neutral-900">
        Website customers by month
      </h2>
      <p className="text-xs text-neutral-500">
        Customers grouped by the month of their first website order, each scored
        on their first 30 days. Excludes customers imported from Shopify and
        marketplace orders. Not affected by the date range above.
      </p>

      <div className={`${tableWrapperClassName} mt-4`}>
        {rows === null ? (
          <p className="p-4 text-sm text-neutral-500">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="p-4 text-sm text-neutral-500">No website orders yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={tableHeadClassName}>First order month</th>
                  <th className={`${tableHeadClassName} text-right`}>
                    New customers
                  </th>
                  <th className={`${tableHeadClassName} text-right`}>
                    Spend in first 30 days
                  </th>
                  <th className={`${tableHeadClassName} text-right`}>
                    Came back within 30 days
                  </th>
                  <th className={`${tableHeadClassName} text-right`}>
                    Orders from returning customers
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.month} className={tableRowClassName}>
                    <td className={tableCellClassName}>
                      {formatMonthKey(row.month)}
                      {!row.complete && (
                        <span className="ml-2 text-xs text-neutral-400">
                          still counting
                        </span>
                      )}
                    </td>
                    <td className={`${tableCellClassName} text-right`}>
                      {row.newCustomers.toLocaleString('en-PH')}
                    </td>
                    <td className={`${tableCellClassName} text-right`}>
                      {formatCentsAsPHP(row.avgFirst30DaysCents)}
                    </td>
                    <td className={`${tableCellClassName} text-right`}>
                      {row.repeatWithin30DaysPct.toFixed(1)}%
                    </td>
                    <td className={`${tableCellClassName} text-right`}>
                      {row.returningOrderSharePct.toFixed(1)}%
                      <span className="ml-1 text-xs text-neutral-400">
                        of {row.ordersInMonth.toLocaleString('en-PH')}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  )
}

/** Re-fetches only on brand change — deliberately independent of the main
 *  loader's date range/channel deps, since these are all-time figures that
 *  don't fit a date window and aren't channel-scoped (see
 *  getCustomerEconomics's own doc comment). */
function useCustomerEconomics(brand: string | undefined) {
  const [result, setResult] = useState<CustomerEconomicsResult | null>(null)

  useEffect(() => {
    let cancelled = false
    getCustomerEconomics({ data: { brand } }).then((r) => {
      if (!cancelled) setResult(r)
    })
    return () => {
      cancelled = true
    }
  }, [brand])

  return result
}

export const Route = createFileRoute('/admin/')({
  validateSearch: z.object({
    range: z.enum(DATE_RANGE_PRESETS).catch('today'),
    from: z.string().optional(),
    to: z.string().optional(),
    brand: z.enum(STOREFRONT_BRANDS).optional(),
    channel: z.enum(CHANNEL_VALUES).optional(),
  }),
  loaderDeps: ({ search }) => ({
    range: search.range,
    from: search.from,
    to: search.to,
    brand: search.brand,
    channel: search.channel,
  }),
  loader: async ({ deps }) => {
    const resolved = resolveDateRange(deps.range, {
      from: deps.from,
      to: deps.to,
    })
    const [
      analytics,
      salesByChannel,
      salesByCustomerType,
      conversionByCountry,
      cancellationHighlights,
    ] = await Promise.all([
      getDashboardAnalytics({
        data: { ...resolved, brand: deps.brand, channel: deps.channel },
      }),
      getSalesByChannel({
        data: { ...resolved, brand: deps.brand, channel: deps.channel },
      }),
      getSalesByCustomerType({
        data: { ...resolved, brand: deps.brand, channel: deps.channel },
      }),
      getConversionRateByCountry({
        data: { ...resolved, brand: deps.brand },
      }),
      getCancellationHighlights({
        data: { ...resolved, brand: deps.brand, channel: deps.channel },
      }),
    ])
    return {
      analytics,
      salesByChannel,
      salesByCustomerType,
      conversionByCountry,
      cancellationHighlights,
    }
  },
  component: AdminPage,
})

function AdminPage() {
  const {
    analytics,
    salesByChannel,
    salesByCustomerType,
    conversionByCountry,
    cancellationHighlights,
  } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const liveCount = useLiveViewerCount(search.brand)
  const customerEconomics = useCustomerEconomics(search.brand)
  const websiteCustomerTrend = useWebsiteCustomerTrend(search.brand)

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

  const salesTrend = percentChange(
    analytics.sales.cents,
    analytics.sales.previousCents,
  )
  const ordersTrend = percentChange(
    analytics.orders.count,
    analytics.orders.previousCount,
  )
  const visitorsTrend = percentChange(
    analytics.visitors.count,
    analytics.visitors.previousCount,
  )
  const conversionTrend =
    analytics.conversionRate.rate !== null &&
    analytics.conversionRate.previousRate !== null
      ? percentChange(
          analytics.conversionRate.rate,
          analytics.conversionRate.previousRate,
        )
      : null
  const aovTrend =
    analytics.averageOrderValue.cents !== null &&
    analytics.averageOrderValue.previousCents !== null
      ? percentChange(
          analytics.averageOrderValue.cents,
          analytics.averageOrderValue.previousCents,
        )
      : null

  // The previous period's own date for each trend point, so the tooltip can
  // say "on 2026-09-28" instead of the generic "previous period" — daily[i]
  // and the previous period's i-th day are index-aligned (both bucketed
  // the same way server-side, see dashboard.ts's bucketPeriod), so the
  // previous date for point i is just the previous range's start date plus
  // i days. Only meaningful for a day-bucketed (multi-day) range — a
  // single-day "Today" view buckets by hour instead, where there's no one
  // previous *date* per point to show.
  const isSingleDayRange = analytics.range.from === analytics.range.to
  const previousRangeStart = previousPeriod(
    analytics.range.from,
    analytics.range.to,
  ).from
  function previousLabelFor(index: number): string | undefined {
    if (isSingleDayRange) return undefined
    const d = new Date(`${previousRangeStart}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + index)
    return d.toISOString().slice(0, 10)
  }

  const salesChartData = analytics.daily.map((d, i) => ({
    label: d.date,
    current: d.salesCents,
    previous: d.previousSalesCents,
    previousLabel: previousLabelFor(i),
  }))
  const ordersChartData = analytics.daily.map((d, i) => ({
    label: d.date,
    current: d.orders,
    previous: d.previousOrders,
    previousLabel: previousLabelFor(i),
  }))
  const visitorsChartData = analytics.daily.map((d, i) => ({
    label: d.date,
    current: d.visitors,
    previous: d.previousVisitors,
    previousLabel: previousLabelFor(i),
  }))
  const conversionChartData = analytics.daily.map((d, i) => ({
    label: d.date,
    current: d.isFuture ? null : (d.conversionRate ?? 0),
    previous: d.previousConversionRate ?? 0,
    previousLabel: previousLabelFor(i),
  }))
  const aovChartData = analytics.daily.map((d, i) => ({
    label: d.date,
    current: d.isFuture ? null : (d.aovCents ?? 0),
    previous: d.previousAovCents ?? 0,
    previousLabel: previousLabelFor(i),
  }))

  const salesByChannelSlices = salesByChannel.channels.map((c) => ({
    label: SOURCE_LABELS[c.source],
    value: Math.max(c.netSalesCents, 0),
    color: CHANNEL_COLORS[c.source],
  }))
  const customerTypeSlices = [
    {
      label: '1st-time customers',
      value: Math.max(salesByCustomerType.firstTime.salesCents, 0),
      color: CUSTOMER_TYPE_COLORS.firstTime,
    },
    {
      label: 'Repeat customers',
      value: Math.max(salesByCustomerType.repeat.salesCents, 0),
      color: CUSTOMER_TYPE_COLORS.repeat,
    },
  ]
  const paymentMethodSlices = [
    {
      label: 'Cash on Delivery',
      value: Math.max(analytics.paymentMethodSplit.cod.salesCents, 0),
      color: PAYMENT_METHOD_COLORS.cod,
    },
    {
      label: 'Online Payment',
      value: Math.max(analytics.paymentMethodSplit.online.salesCents, 0),
      color: PAYMENT_METHOD_COLORS.online,
    },
  ]

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="Home"
        subtitle="A quick look at your store."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <LiveViewersBadge count={liveCount} />
            <FilterDropdown
              label="Brand"
              value={search.brand}
              options={BRAND_OPTIONS}
              onChange={(brand) =>
                navigate({ search: (prev) => ({ ...prev, brand }) })
              }
            />
            <FilterDropdown
              label="Channel"
              value={search.channel}
              options={CHANNEL_OPTIONS}
              onChange={(channel) =>
                navigate({ search: (prev) => ({ ...prev, channel }) })
              }
            />
            <DateRangePicker
              preset={search.range}
              from={analytics.range.from}
              to={analytics.range.to}
              onChange={handleRangeChange}
            />
          </div>
        }
      />
      <DeliveryProblemsNotice />
      <PendingFitsNotice />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Card className="p-5">
          <p className="text-sm font-medium text-neutral-500">Sales</p>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
            <div className="flex items-center gap-2">
              <p className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
                {formatCentsAsPHP(analytics.sales.cents)}
              </p>
              <MetricSparkline
                values={analytics.daily.map((d) => d.salesCents ?? 0)}
                color={SALES_COLOR}
              />
            </div>
            <TrendTag value={salesTrend} />
          </div>
          <div className="mt-4">
            <TrendLineChart
              data={salesChartData}
              color={SALES_COLOR}
              formatValue={formatCentsAsPHP}
              syncId="dashboard-trends"
            />
          </div>
        </Card>

        <Card className="p-5">
          <p className="text-sm font-medium text-neutral-500">Orders</p>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
            <div className="flex items-center gap-2">
              <p className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
                {analytics.orders.count}
              </p>
              <MetricSparkline
                values={analytics.daily.map((d) => d.orders ?? 0)}
                color={ORDERS_COLOR}
              />
            </div>
            <TrendTag value={ordersTrend} />
          </div>
          <div className="mt-4">
            <TrendLineChart
              data={ordersChartData}
              color={ORDERS_COLOR}
              formatValue={(v) => `${v} ${v === 1 ? 'order' : 'orders'}`}
              syncId="dashboard-trends"
            />
          </div>
        </Card>

        <Card className="p-5">
          <p className="text-sm font-medium text-neutral-500">Visitors</p>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
            <p className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
              {analytics.visitors.count}
            </p>
            <TrendTag value={visitorsTrend} />
          </div>
          <div className="mt-4">
            <TrendLineChart
              data={visitorsChartData}
              color={VISITORS_COLOR}
              formatValue={(v) => `${v} ${v === 1 ? 'visitor' : 'visitors'}`}
              syncId="dashboard-trends"
            />
          </div>
        </Card>

        <Card className="p-5">
          <p className="text-sm font-medium text-neutral-500">
            Conversion rate
          </p>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
            <div className="flex items-center gap-2">
              <p className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
                {analytics.conversionRate.rate === null
                  ? '—'
                  : `${analytics.conversionRate.rate.toFixed(2)}%`}
              </p>
              <MetricSparkline
                values={analytics.daily.map((d) => d.conversionRate ?? 0)}
                color={CONVERSION_COLOR}
              />
            </div>
            <TrendTag value={conversionTrend} />
          </div>
          <div className="mt-4">
            <TrendLineChart
              data={conversionChartData}
              color={CONVERSION_COLOR}
              formatValue={(v) => `${v.toFixed(2)}%`}
              syncId="dashboard-trends"
            />
          </div>
        </Card>

        <Card className="p-5">
          <p className="text-sm font-medium text-neutral-500">
            Average order value
          </p>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
            <div className="flex items-center gap-2">
              <p className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
                {analytics.averageOrderValue.cents === null
                  ? '—'
                  : formatCentsAsPHP(analytics.averageOrderValue.cents)}
              </p>
              <MetricSparkline
                values={analytics.daily.map((d) => d.aovCents ?? 0)}
                color={AOV_COLOR}
              />
            </div>
            <TrendTag value={aovTrend} />
          </div>
          <div className="mt-4">
            <TrendLineChart
              data={aovChartData}
              color={AOV_COLOR}
              formatValue={formatCentsAsPHP}
              syncId="dashboard-trends"
            />
          </div>
        </Card>

        <Card className="p-5">
          <p className="text-sm font-medium text-neutral-500">
            Average customer lifetime value
          </p>
          <p className="mt-2 text-3xl font-semibold text-neutral-900">
            {customerEconomics?.averageLifetimeValueCents == null
              ? '—'
              : formatCentsAsPHP(customerEconomics.averageLifetimeValueCents)}
          </p>
          <p className="mt-1 text-xs text-neutral-400">
            {customerEconomics && customerEconomics.customerCount > 0
              ? `Across ${customerEconomics.customerCount} customer${customerEconomics.customerCount === 1 ? '' : 's'}, all-time`
              : 'All-time — not scoped to the date range above'}
          </p>

          <div className="mt-4 grid grid-cols-2 gap-4 border-t border-neutral-100 pt-4">
            <div>
              <p className="text-xs text-neutral-500">Repeat purchase rate</p>
              <p className="mt-1 text-lg font-semibold text-neutral-900">
                {customerEconomics?.repeatPurchaseRatePct == null
                  ? '—'
                  : `${customerEconomics.repeatPurchaseRatePct.toFixed(1)}%`}
              </p>
            </div>
            <div>
              <p className="text-xs text-neutral-500">Avg orders / customer</p>
              <p className="mt-1 text-lg font-semibold text-neutral-900">
                {customerEconomics?.averageOrdersPerCustomer == null
                  ? '—'
                  : customerEconomics.averageOrdersPerCustomer.toFixed(2)}
              </p>
            </div>
          </div>
        </Card>
      </div>

      <CancellationHighlightsCard
        highlights={cancellationHighlights}
        search={search}
      />

      <WebsiteCustomerTrendCard trend={websiteCustomerTrend} />

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="p-6">
          <h2 className="text-sm font-semibold text-neutral-900">
            Sales by Channel
          </h2>
          <p className="text-xs text-neutral-500">
            Net sales — gross sales minus discounts and refunds
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-6 sm:gap-10">
            <DonutChart slices={salesByChannelSlices} />
            <div className="flex flex-col gap-3">
              {salesByChannel.channels.map((c) => (
                <div
                  key={c.source}
                  className="flex items-center justify-between gap-4 sm:gap-8"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="size-2.5 rounded-full"
                      style={{ backgroundColor: CHANNEL_COLORS[c.source] }}
                    />
                    <span className="text-sm text-neutral-700">
                      {SOURCE_LABELS[c.source]}
                    </span>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-semibold text-neutral-900">
                      {formatCentsAsPHP(c.netSalesCents)}
                    </p>
                    <p className="text-xs text-neutral-500">
                      {c.orderCount} {c.orderCount === 1 ? 'order' : 'orders'}
                    </p>
                  </div>
                </div>
              ))}
              {salesByChannel.channels.length === 0 && (
                <p className="text-sm text-neutral-400">
                  No sales in this range.
                </p>
              )}
            </div>
          </div>
        </Card>

        <Card className="p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">
                1st-time vs. Repeat Customers
              </h2>
              <p className="text-xs text-neutral-500">
                Sales split by whether the customer had already ordered before
                this range
              </p>
            </div>
            {salesByCustomerType.retentionRatePct !== null && (
              <div className="text-right">
                <p className="text-xl font-semibold text-neutral-900">
                  {salesByCustomerType.retentionRatePct.toFixed(1)}%
                </p>
                <p className="text-xs text-neutral-400">retention rate</p>
              </div>
            )}
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-6 sm:gap-10">
            <DonutChart slices={customerTypeSlices} />
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-4 sm:gap-8">
                <div className="flex items-center gap-2">
                  <span
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: CUSTOMER_TYPE_COLORS.firstTime }}
                  />
                  <span className="text-sm text-neutral-700">
                    1st-time customers
                  </span>
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold text-neutral-900">
                    {formatCentsAsPHP(salesByCustomerType.firstTime.salesCents)}
                  </p>
                  <p className="text-xs text-neutral-400">
                    {salesByCustomerType.firstTime.customerCount} customer
                    {salesByCustomerType.firstTime.customerCount === 1
                      ? ''
                      : 's'}
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-between gap-4 sm:gap-8">
                <div className="flex items-center gap-2">
                  <span
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: CUSTOMER_TYPE_COLORS.repeat }}
                  />
                  <span className="text-sm text-neutral-700">
                    Repeat customers
                  </span>
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold text-neutral-900">
                    {formatCentsAsPHP(salesByCustomerType.repeat.salesCents)}
                  </p>
                  <p className="text-xs text-neutral-400">
                    {salesByCustomerType.repeat.customerCount} customer
                    {salesByCustomerType.repeat.customerCount === 1 ? '' : 's'}
                  </p>
                </div>
              </div>
              {salesByCustomerType.firstTime.customerCount === 0 &&
                salesByCustomerType.repeat.customerCount === 0 && (
                  <p className="text-sm text-neutral-400">
                    No customers in this range.
                  </p>
                )}
            </div>
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="text-sm font-semibold text-neutral-900">
            Cash on Delivery vs. Online Payment
          </h2>
          <p className="text-xs text-neutral-500">
            Online Store customers only — TikTok/Shopee/Lazada never offer COD
            through us
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-6 sm:gap-10">
            <DonutChart slices={paymentMethodSlices} />
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-4 sm:gap-8">
                <div className="flex items-center gap-2">
                  <span
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: PAYMENT_METHOD_COLORS.cod }}
                  />
                  <span className="text-sm text-neutral-700">
                    Cash on Delivery
                  </span>
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold text-neutral-900">
                    {formatCentsAsPHP(
                      analytics.paymentMethodSplit.cod.salesCents,
                    )}
                  </p>
                  <p className="text-xs text-neutral-400">
                    {analytics.paymentMethodSplit.cod.orderCount} order
                    {analytics.paymentMethodSplit.cod.orderCount === 1
                      ? ''
                      : 's'}
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-between gap-4 sm:gap-8">
                <div className="flex items-center gap-2">
                  <span
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: PAYMENT_METHOD_COLORS.online }}
                  />
                  <span className="text-sm text-neutral-700">
                    Online Payment
                  </span>
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold text-neutral-900">
                    {formatCentsAsPHP(
                      analytics.paymentMethodSplit.online.salesCents,
                    )}
                  </p>
                  <p className="text-xs text-neutral-400">
                    {analytics.paymentMethodSplit.online.orderCount} order
                    {analytics.paymentMethodSplit.online.orderCount === 1
                      ? ''
                      : 's'}
                  </p>
                </div>
              </div>
              {analytics.paymentMethodSplit.cod.orderCount === 0 &&
                analytics.paymentMethodSplit.online.orderCount === 0 && (
                  <p className="text-sm text-neutral-400">
                    No Online Store orders in this range.
                  </p>
                )}
            </div>
          </div>
        </Card>
      </div>

      <Card className="mt-4 p-6">
        <h2 className="text-sm font-semibold text-neutral-900">
          Conversion Rate by Country
        </h2>
        <p className="text-xs text-neutral-500">
          Only countries with at least one real order in this range are shown —
          a country that only ever sends page views with no orders is almost
          always non-customer/bot traffic, not a market worth reading a rate
          for.
        </p>

        <div className={`${tableWrapperClassName} mt-4`}>
          {conversionByCountry.length === 0 ? (
            <p className="p-4 text-sm text-neutral-500">
              No orders in this range.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className={tableHeadClassName}>Country</th>
                    <th className={`${tableHeadClassName} text-right`}>
                      Visitors
                    </th>
                    <th className={`${tableHeadClassName} text-right`}>
                      Orders
                    </th>
                    <th className={`${tableHeadClassName} text-right`}>
                      Conversion rate
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {conversionByCountry.map((row) => (
                    <tr key={row.country} className={tableRowClassName}>
                      <td className={tableCellClassName}>{row.countryName}</td>
                      <td className={`${tableCellClassName} text-right`}>
                        {row.visitors}
                      </td>
                      <td className={`${tableCellClassName} text-right`}>
                        {row.orders}
                      </td>
                      <td className={`${tableCellClassName} text-right`}>
                        {row.conversionRate !== null ? (
                          `${row.conversionRate.toFixed(1)}%`
                        ) : (
                          <span className="text-neutral-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      <p className="mt-3 text-xs text-neutral-400">
        Sales and orders are calculated from real order data; cancelled and
        failed orders are excluded from sales. Visitors count unique anonymous
        browser ids seen on the storefront during the selected period — visits
        before this feature shipped aren't counted retroactively. Conversion
        rate is online-store orders ÷ unique visitors. Average order value is
        sales ÷ orders over the selected range. Dashed lines show the previous
        period for comparison. Average customer lifetime value, repeat purchase
        rate, and average orders per customer are all computed over the same
        customer population — everyone who's spent more than ₱0, all-time, not
        affected by the date range above. Repeat purchase rate is the share of
        those customers with 2 or more orders.
      </p>
    </div>
  )
}

function CancellationHighlightsCard({
  highlights,
  search,
}: {
  highlights: CancellationHighlightsResult
  search: { range: DateRangePreset; from?: string; to?: string }
}) {
  const totals = highlights.channels.reduce(
    (acc, c) => ({
      failedDelivery: acc.failedDelivery + c.failedDelivery,
      outOfStock: acc.outOfStock + c.outOfStock,
      failedDeliveryCents: acc.failedDeliveryCents + c.failedDeliveryCents,
      outOfStockCents: acc.outOfStockCents + c.outOfStockCents,
    }),
    {
      failedDelivery: 0,
      outOfStock: 0,
      failedDeliveryCents: 0,
      outOfStockCents: 0,
    },
  )
  // Only list channels that actually have some, rather than a row of zeros.
  const channelsWithAny = highlights.channels.filter(
    (c) => c.failedDelivery > 0 || c.outOfStock > 0,
  )
  return (
    <Card className="mt-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-neutral-900">
            Failed Delivery &amp; Out of Stock
          </h2>
          <p className="text-xs text-neutral-500">
            Parcels that came back undelivered (website, TikTok &ldquo;Package
            delivery failed&rdquo;, Shopee cancelled after shipping) and
            out-of-stock cancellations, for the date range above
          </p>
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          <Link
            to="/admin/analytics/cancelled-returns"
            search={{
              range: search.range,
              from: search.from,
              to: search.to,
              compare: false,
              minSample: 10,
            }}
            className="text-xs font-medium text-neutral-600 underline underline-offset-2 hover:text-neutral-900"
          >
            View cancelled &amp; returns
          </Link>
          <Link
            to="/admin/returns"
            search={{
              tab: 'missing',
              range: search.range,
              from: search.from,
              to: search.to,
            }}
            className="text-xs font-medium text-neutral-600 underline underline-offset-2 hover:text-neutral-900"
          >
            Missing items
          </Link>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-md bg-red-50 px-4 py-3">
          <p className="text-xs text-red-700">Failed Delivery</p>
          <p className="mt-1 text-2xl font-semibold text-red-700">
            {totals.failedDelivery}
          </p>
          <p className="mt-0.5 text-xs text-red-700">
            {formatCentsAsPHP(totals.failedDeliveryCents)} returned to us
          </p>
        </div>
        <div className="rounded-md bg-amber-50 px-4 py-3">
          <p className="text-xs text-amber-700">Out of Stock</p>
          <p className="mt-1 text-2xl font-semibold text-amber-700">
            {totals.outOfStock}
          </p>
          <p className="mt-0.5 text-xs text-amber-700">
            {formatCentsAsPHP(totals.outOfStockCents)} lost sales
          </p>
        </div>
      </div>

      {channelsWithAny.length === 0 && (
        <p className="mt-3 text-xs text-neutral-400">
          No failed deliveries or out-of-stock cancellations in this range.
        </p>
      )}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {channelsWithAny.map((c) => (
          <div
            key={c.source}
            className="rounded-md border border-neutral-200 px-4 py-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-medium text-neutral-800">
                <span
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: CHANNEL_COLORS[c.source] }}
                />
                {SOURCE_LABELS[c.source]}
              </span>
              <span className="text-xs text-neutral-500">
                {c.totalCancelled} cancelled
              </span>
            </div>
            <div className="mt-2 flex justify-between text-sm">
              <span className="text-neutral-600">Failed Delivery</span>
              <span className="font-semibold text-red-700">
                {c.failedDelivery}
                <span className="ml-1.5 text-xs font-normal text-neutral-500">
                  {formatCentsAsPHP(c.failedDeliveryCents)}
                </span>
              </span>
            </div>
            <div className="mt-1 flex justify-between text-sm">
              <span className="text-neutral-600">Out of Stock</span>
              <span className="font-semibold text-amber-700">
                {c.outOfStock}
                <span className="ml-1.5 text-xs font-normal text-neutral-500">
                  {formatCentsAsPHP(c.outOfStockCents)}
                </span>
              </span>
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}

function LiveViewersBadge({ count }: { count: number | null }) {
  if (count === null) return null
  return (
    <span
      title="Unique visitors who loaded a page in the last 5 minutes"
      className="flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-600"
    >
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-75" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-green-500" />
      </span>
      {count} live now
    </span>
  )
}

function TrendTag({ value }: { value: number | null }) {
  if (value === null) return null
  const tone = value > 0 ? 'positive' : value < 0 ? 'negative' : 'neutral'
  const colorClass =
    tone === 'positive'
      ? 'text-green-700 bg-green-50'
      : tone === 'negative'
        ? 'text-red-700 bg-red-50'
        : 'text-neutral-600 bg-neutral-100'
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-xs font-medium ${colorClass}`}
    >
      {value > 0 ? '+' : ''}
      {value}%
    </span>
  )
}
