import { useState } from 'react'
import { z } from 'zod'
import {
  createFileRoute,
  Link,
  useNavigate,
  useRouter,
} from '@tanstack/react-router'
import {
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Search,
  TriangleAlert,
} from 'lucide-react'
import {
  bulkCancelOrders,
  getOrdersCount,
  getOrdersOverview,
  listOrders,
  recheckPendingPayments,
} from '#/server/admin/orders'
import type { OrderWithCustomer, OrdersOverview } from '#/server/admin/orders'
import type { OrderSource } from '#/types/entities'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import {
  DATE_RANGE_PRESETS,
  percentChange,
  resolveDateRange,
} from '#/lib/utils/date-range'
import type { DateRangePreset } from '#/lib/utils/date-range'
import { shippingZoneForRegion } from '#/lib/checkout/shipping'
import type { ShippingZone } from '#/lib/checkout/shipping'
import { PageHeader } from '#/components/admin/PageHeader'
import { Card } from '#/components/admin/Card'
import { Badge, StatusBadge } from '#/components/admin/Badge'
import { DateRangePicker } from '#/components/admin/DateRangePicker'
import { FilterDropdown } from '#/components/admin/FilterDropdown'
import { SparkLine } from '#/components/admin/LineChart'
import { OrderCard } from '#/components/admin/OrderCard'
import {
  buttonSecondaryClassName,
  inputClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'

// Tighter vertical padding than the shared tableCellClassName, scoped to
// this page only — this table has a lot of rows and staff want more of
// them visible without scrolling.
const tableCellClassName = 'px-4 py-1.5 text-sm text-neutral-900'

const PAGE_SIZE = 50

const ORDER_STATUSES = [
  'pending_payment',
  'paid',
  'processing',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
  'failed',
] as const

const SOURCE_LABELS: Record<OrderSource, string> = {
  storefront: 'Online Store',
  admin: 'Admin (manual)',
  tiktok_shop: 'TikTok Shop',
  shopee: 'Shopee',
  lazada: 'Lazada',
}

const PAYMENT_STATUS_OPTIONS = [
  { value: 'pending_payment', label: 'Pending Payment' },
  { value: 'paid', label: 'Paid' },
  { value: 'refunded', label: 'Refunded' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'failed', label: 'Failed' },
  { value: 'gift_card', label: 'Gift card' },
] as const

const FULFILLMENT_STATUS_OPTIONS = [
  { value: 'fulfilled', label: 'Fulfilled' },
  { value: 'unfulfilled', label: 'Unfulfilled' },
  { value: 'pending', label: 'Awaiting Shipment' },
  { value: 'packed', label: 'Awaiting Collection' },
  { value: 'in_transit', label: 'In Transit' },
  { value: 'delivered', label: 'Delivered' },
] as const

const CHANNEL_OPTIONS = [
  { value: 'storefront', label: 'Online Store' },
  { value: 'tiktok_shop', label: 'TikTok Shop' },
  { value: 'shopee', label: 'Shopee' },
  { value: 'lazada', label: 'Lazada' },
] as const

// Spades/Ysrael/Aspire 365 share this database, distinguished by which
// storefront the order was placed on — see server/storefront/domain.ts.
const BRAND_OPTIONS = [
  { value: 'spades', label: 'Spades' },
  { value: 'ysrael', label: 'Ysrael' },
  { value: 'aspire365', label: 'Aspire 365' },
] as const

const BRAND_LABELS: Record<string, string> = {
  spades: 'Spades',
  ysrael: 'Ysrael',
  aspire365: 'Aspire 365',
}

type CancellationReason =
  'failed_delivery' | 'customer_request' | 'out_of_stock'

const CANCELLATION_REASON_LABELS: Record<CancellationReason, string> = {
  failed_delivery: 'Failed delivery',
  customer_request: 'Customer request',
  out_of_stock: 'Out of stock',
}

const ZONE_LABELS: Record<ShippingZone, string> = {
  metro_manila: 'Metro Manila',
  luzon: 'Luzon Provinces',
  visayas: 'Visayas',
  mindanao: 'Mindanao',
}

const DELIVERY_METHOD_OPTIONS = [
  { value: 'metro_manila', label: 'Metro Manila' },
  { value: 'luzon', label: 'Luzon Provinces' },
  { value: 'visayas', label: 'Visayas' },
  { value: 'mindanao', label: 'Mindanao' },
  { value: 'international', label: 'International' },
] as const

const PRE_ORDER_OPTIONS = [
  { value: 'yes', label: 'Pre-Order Only' },
  { value: 'no', label: 'Excluding Pre-Order' },
] as const

const FACEBOOK_ADS_OPTIONS = [
  { value: 'yes', label: 'Facebook Ads Only' },
] as const

interface OrderShippingAddress {
  country?: string
  region: string
  [key: string]: unknown
}

export const Route = createFileRoute('/admin/orders/')({
  validateSearch: z.object({
    status: z.enum([...ORDER_STATUSES, 'gift_card']).optional(),
    source: z
      .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
      .optional(),
    brand: z.enum(['spades', 'ysrael', 'aspire365']).optional(),
    fulfillment: z
      .enum([
        'unfulfilled',
        'fulfilled',
        'pending',
        'packed',
        'in_transit',
        'delivered',
      ])
      .optional(),
    zone: z
      .enum(['metro_manila', 'luzon', 'visayas', 'mindanao', 'international'])
      .optional(),
    preOrder: z.enum(['yes', 'no']).optional(),
    fbclid: z.enum(['yes']).optional(),
    hideCancelled: z.boolean().optional(),
    q: z.string().optional(),
    staleUnfulfilled: z.boolean().optional(),
    staleTiktokAwaitingShipment: z.boolean().optional(),
    page: z.number().int().min(1).catch(1),
    range: z.enum(DATE_RANGE_PRESETS).catch('today'),
    from: z.string().optional(),
    to: z.string().optional(),
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ deps }) => {
    const resolved = resolveDateRange(deps.range, {
      from: deps.from,
      to: deps.to,
    })
    const filters = {
      status: deps.status,
      source: deps.source,
      brand: deps.brand,
      fulfillment: deps.fulfillment,
      zone: deps.zone,
      preOrder: deps.preOrder,
      fbclid: deps.fbclid,
      hideCancelled: deps.hideCancelled,
      q: deps.q,
      staleUnfulfilled: deps.staleUnfulfilled,
      staleTiktokAwaitingShipment: deps.staleTiktokAwaitingShipment,
    }
    const overviewPromise: Promise<OrdersOverview> = getOrdersOverview({
      data: resolved,
    })
    const [
      orders,
      { total },
      overview,
      { total: noticeCount },
      { total: tiktokNoticeCount },
    ] = await Promise.all([
      listOrders({
        data: { ...filters, page: deps.page, pageSize: PAGE_SIZE },
      }),
      getOrdersCount({ data: filters }),
      overviewPromise,
      // Independent of whatever filters are currently applied — these are
      // the two Notice buttons' own badge counts, always "how many right
      // now," not "how many match the current filter view."
      getOrdersCount({ data: { staleUnfulfilled: true } }),
      getOrdersCount({ data: { staleTiktokAwaitingShipment: true } }),
    ])
    return { orders, total, overview, noticeCount, tiktokNoticeCount }
  },
  component: OrdersPage,
})

function OrdersPage() {
  const {
    orders,
    total,
    overview,
    noticeCount,
    tiktokNoticeCount,
  }: {
    orders: OrderWithCustomer[]
    total: number
    overview: OrdersOverview
    noticeCount: number
    tiktokNoticeCount: number
  } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const router = useRouter()
  const [searchInput, setSearchInput] = useState(search.q ?? '')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [openItemsFor, setOpenItemsFor] = useState<string | null>(null)
  const [bulkRestock, setBulkRestock] = useState(true)
  const [bulkReason, setBulkReason] = useState<CancellationReason | ''>('')
  const [bulkCancelling, setBulkCancelling] = useState(false)
  const [bulkError, setBulkError] = useState<string | null>(null)
  // Failed delivery: units of each order line staff confirmed the courier
  // brought back (unticked = 0, i.e. lost in transit).
  const [returnedQty, setReturnedQty] = useState<Record<string, number>>({})
  const [rechecking, setRechecking] = useState(false)
  const [recheckResult, setRecheckResult] = useState<string | null>(null)

  async function handleRecheckPendingPayments() {
    setRechecking(true)
    setRecheckResult(null)
    try {
      const result = await recheckPendingPayments()
      setRecheckResult(
        result.recovered.length === 0
          ? `Checked ${result.checked} pending payment${result.checked === 1 ? '' : 's'} — nothing stuck.`
          : `Recovered ${result.recovered.length} order${result.recovered.length === 1 ? '' : 's'} that paid but never got created: ${result.recovered.map((r) => r.orderNumber).join(', ')}.`,
      )
      if (result.recovered.length > 0) await router.invalidate()
    } catch (err) {
      setRecheckResult(getErrorMessage(err))
    } finally {
      setRechecking(false)
    }
  }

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

  function handleSearchSubmit(event: React.FormEvent) {
    event.preventDefault()
    navigate({
      search: (prev) => ({
        ...prev,
        q: searchInput.trim() || undefined,
        page: 1,
      }),
    })
  }

  function toggleAll() {
    setSelected((prev) =>
      prev.size === orders.length
        ? new Set()
        : new Set(orders.map((o) => o.id)),
    )
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function handleBulkCancel() {
    if (selected.size === 0) return
    if (!bulkReason) {
      setBulkError('Please select a reason for cancelling.')
      return
    }
    const isFailedDelivery = bulkReason === 'failed_delivery'
    const checklistItems = isFailedDelivery
      ? selectedOrdersOnPage.flatMap((o) => o.order_items)
      : []
    const missingUnits = checklistItems.reduce(
      (sum, item) => sum + item.quantity - (returnedQty[item.id] ?? 0),
      0,
    )
    if (
      !confirm(
        `Cancel ${selected.size} order${selected.size === 1 ? '' : 's'}? This can't be undone.` +
          (missingUnits > 0
            ? `\n\n${missingUnits} item${missingUnits === 1 ? ' was' : 's were'} NOT returned by the courier. ${missingUnits === 1 ? 'It' : 'They'} won't be restocked and will be recorded as missing.`
            : ''),
      )
    ) {
      return
    }
    setBulkCancelling(true)
    setBulkError(null)
    try {
      const result = await bulkCancelOrders({
        data: {
          orderIds: Array.from(selected),
          restock: bulkRestock,
          reason: bulkReason,
          ...(isFailedDelivery
            ? {
                returnedItems: checklistItems.map((item) => ({
                  orderItemId: item.id,
                  returnedQuantity: returnedQty[item.id] ?? 0,
                })),
              }
            : {}),
        },
      })
      if (result.skipped > 0) {
        setBulkError(
          `${result.cancelled} cancelled, ${result.skipped} skipped (already past a cancellable status).`,
        )
      }
      setSelected(new Set())
      setReturnedQty({})
      router.invalidate()
    } catch (err) {
      setBulkError(getErrorMessage(err))
    } finally {
      setBulkCancelling(false)
    }
  }

  const selectedOrdersOnPage = orders.filter((o) => selected.has(o.id))

  const page = search.page
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const rangeStartIndex = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const rangeEndIndex = Math.min(page * PAGE_SIZE, total)

  const statCards = [
    {
      label: 'Orders',
      value: overview.orders.count,
      trend: percentChange(
        overview.orders.count,
        overview.orders.previousCount,
      ),
      spark: overview.orders.daily,
    },
    {
      label: 'Items ordered',
      value: overview.itemsOrdered.count,
      trend: percentChange(
        overview.itemsOrdered.count,
        overview.itemsOrdered.previousCount,
      ),
    },
    {
      label: 'Returns',
      value: overview.returns.count,
      trend: percentChange(
        overview.returns.count,
        overview.returns.previousCount,
      ),
    },
    {
      label: 'Orders fulfilled',
      value: overview.fulfilled.count,
      trend: percentChange(
        overview.fulfilled.count,
        overview.fulfilled.previousCount,
      ),
    },
    {
      label: 'Orders delivered',
      value: overview.delivered.count,
      trend: percentChange(
        overview.delivered.count,
        overview.delivered.previousCount,
      ),
    },
    {
      label: 'Failed/Cancelled',
      value: overview.failedOrCancelled.count,
      trend: percentChange(
        overview.failedOrCancelled.count,
        overview.failedOrCancelled.previousCount,
      ),
    },
  ]

  return (
    <div className="w-full px-8 py-10">
      <PageHeader
        title="Orders"
        subtitle={`${total} ${total === 1 ? 'order' : 'orders'}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={rechecking}
              onClick={() => void handleRecheckPendingPayments()}
              className={buttonSecondaryClassName}
              title="Checks every pending online payment against Xendit and creates any order that was actually paid but never got created"
            >
              {rechecking ? 'Checking…' : 'Recheck pending payments'}
            </button>
            <DateRangePicker
              preset={search.range}
              from={overview.range.from}
              to={overview.range.to}
              onChange={handleRangeChange}
            />
          </div>
        }
      />

      {recheckResult && (
        <p className="mb-4 -mt-3 text-sm text-neutral-600">{recheckResult}</p>
      )}

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {statCards.map((stat) => (
          <Card key={stat.label} className="p-3.5">
            <p className="text-xs font-medium text-neutral-500">{stat.label}</p>
            <div className="mt-1 flex items-end justify-between gap-2">
              <p className="text-xl font-semibold text-neutral-900">
                {stat.value}
              </p>
              {typeof stat.trend === 'number' && (
                <TrendTag value={stat.trend} />
              )}
            </div>
            {stat.spark && stat.spark.length > 1 && (
              <div className="mt-1.5">
                <SparkLine
                  values={stat.spark}
                  tone={
                    typeof stat.trend === 'number' && stat.trend !== 0
                      ? stat.trend > 0
                        ? 'positive'
                        : 'negative'
                      : 'neutral'
                  }
                />
              </div>
            )}
          </Card>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <form onSubmit={handleSearchSubmit} className="w-full max-w-xs">
          <div className="relative">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-neutral-400"
            />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search orders, customers, or a total (e.g. 947.00)"
              className={`${inputClassName} w-full pl-8`}
            />
          </div>
        </form>

        <div className="flex flex-wrap gap-2">
          <FilterDropdown
            label="Payment"
            value={search.status}
            options={PAYMENT_STATUS_OPTIONS}
            onChange={(status) =>
              navigate({
                search: (prev) => ({
                  ...prev,
                  status,
                  // Asking for cancelled orders while hiding them would
                  // always show an empty list.
                  hideCancelled:
                    status === 'cancelled' ? undefined : prev.hideCancelled,
                  page: 1,
                }),
              })
            }
          />
          <FilterDropdown
            label="Fulfillment Status"
            value={search.fulfillment}
            options={FULFILLMENT_STATUS_OPTIONS}
            onChange={(fulfillment) =>
              navigate({
                search: (prev) => ({ ...prev, fulfillment, page: 1 }),
              })
            }
          />
          <FilterDropdown
            label="Channel"
            value={search.source}
            options={CHANNEL_OPTIONS}
            onChange={(source) =>
              navigate({ search: (prev) => ({ ...prev, source, page: 1 }) })
            }
          />
          <FilterDropdown
            label="Brand"
            value={search.brand}
            options={BRAND_OPTIONS}
            onChange={(brand) =>
              navigate({ search: (prev) => ({ ...prev, brand, page: 1 }) })
            }
          />
          <FilterDropdown
            label="Delivery Method"
            value={search.zone}
            options={DELIVERY_METHOD_OPTIONS}
            onChange={(zone) =>
              navigate({ search: (prev) => ({ ...prev, zone, page: 1 }) })
            }
          />
          <FilterDropdown
            label="Pre-Order"
            value={search.preOrder}
            options={PRE_ORDER_OPTIONS}
            onChange={(preOrder) =>
              navigate({ search: (prev) => ({ ...prev, preOrder, page: 1 }) })
            }
          />
          <FilterDropdown
            label="Facebook Ads"
            value={search.fbclid}
            options={FACEBOOK_ADS_OPTIONS}
            onChange={(fbclid) =>
              navigate({ search: (prev) => ({ ...prev, fbclid, page: 1 }) })
            }
          />
          <button
            type="button"
            aria-pressed={Boolean(search.hideCancelled)}
            onClick={() =>
              navigate({
                search: (prev) => ({
                  ...prev,
                  hideCancelled: prev.hideCancelled ? undefined : true,
                  status:
                    !prev.hideCancelled && prev.status === 'cancelled'
                      ? undefined
                      : prev.status,
                  page: 1,
                }),
              })
            }
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
              search.hideCancelled
                ? 'bg-neutral-900 text-white hover:bg-neutral-800'
                : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'
            }`}
          >
            <EyeOff size={13} />
            Hide cancelled
          </button>
          <button
            type="button"
            title="Online Store orders placed more than 7 days ago with no shipment created yet — marketplace orders aren't included, since their fulfillment SLA is the marketplace's own."
            onClick={() =>
              navigate({
                search: (prev) =>
                  search.staleUnfulfilled
                    ? { ...prev, staleUnfulfilled: undefined, page: 1 }
                    : {
                        ...prev,
                        staleUnfulfilled: true,
                        staleTiktokAwaitingShipment: undefined,
                        status: undefined,
                        source: undefined,
                        fulfillment: undefined,
                        zone: undefined,
                        preOrder: undefined,
                        q: undefined,
                        page: 1,
                      },
              })
            }
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
              search.staleUnfulfilled
                ? 'bg-red-600 text-white hover:bg-red-700'
                : noticeCount > 0
                  ? 'bg-red-50 text-red-700 hover:bg-red-100'
                  : 'bg-neutral-100 text-neutral-500 hover:bg-neutral-200'
            }`}
          >
            <TriangleAlert size={13} />
            Notice
            {noticeCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold ${
                  search.staleUnfulfilled
                    ? 'bg-white/25 text-white'
                    : 'bg-red-600 text-white'
                }`}
              >
                {noticeCount}
              </span>
            )}
          </button>
          <button
            type="button"
            title="TikTok Shop orders placed more than 36 hours ago still awaiting shipment arrangement — easy to lose track of since they sit outside the Online Store fulfillment workflow staff check by habit."
            onClick={() =>
              navigate({
                search: (prev) =>
                  search.staleTiktokAwaitingShipment
                    ? {
                        ...prev,
                        staleTiktokAwaitingShipment: undefined,
                        page: 1,
                      }
                    : {
                        ...prev,
                        staleTiktokAwaitingShipment: true,
                        staleUnfulfilled: undefined,
                        status: undefined,
                        source: undefined,
                        fulfillment: undefined,
                        zone: undefined,
                        preOrder: undefined,
                        q: undefined,
                        page: 1,
                      },
              })
            }
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
              search.staleTiktokAwaitingShipment
                ? 'bg-amber-600 text-white hover:bg-amber-700'
                : tiktokNoticeCount > 0
                  ? 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                  : 'bg-neutral-100 text-neutral-500 hover:bg-neutral-200'
            }`}
          >
            <TriangleAlert size={13} />
            TikTok Notice
            {tiktokNoticeCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold ${
                  search.staleTiktokAwaitingShipment
                    ? 'bg-white/25 text-white'
                    : 'bg-amber-600 text-white'
                }`}
              >
                {tiktokNoticeCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {selected.size > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-2.5">
          <span className="text-sm font-medium text-neutral-700">
            {selected.size} selected
          </span>
          <Link
            to="/admin/orders/bulk-fulfill"
            search={{ ids: Array.from(selected).join(',') }}
            className={buttonSecondaryClassName}
          >
            Mark selected as fulfilled
          </Link>
          <span className="h-4 w-px bg-neutral-300" />
          <label className="flex items-center gap-1.5 text-sm text-neutral-600">
            <input
              type="checkbox"
              checked={bulkRestock}
              onChange={(e) => setBulkRestock(e.target.checked)}
            />
            Restock inventory
          </label>
          <select
            value={bulkReason}
            onChange={(e) =>
              setBulkReason(e.target.value as CancellationReason | '')
            }
            className={`${inputClassName} w-auto`}
          >
            <option value="">Reason for cancellation…</option>
            {(
              Object.keys(CANCELLATION_REASON_LABELS) as CancellationReason[]
            ).map((r) => (
              <option key={r} value={r}>
                {CANCELLATION_REASON_LABELS[r]}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={bulkCancelling || !bulkReason}
            onClick={handleBulkCancel}
            className={buttonSecondaryClassName}
          >
            {bulkCancelling ? 'Cancelling…' : 'Cancel selected orders'}
          </button>
          {bulkError && (
            <span className="text-sm text-red-600">{bulkError}</span>
          )}
          {bulkReason === 'out_of_stock' && (
            <span className="text-sm text-neutral-500">
              Online Store customers will be emailed that an item ran out.
            </span>
          )}
          {bulkReason === 'failed_delivery' && (
            <ReturnedItemsChecklist
              orders={selectedOrdersOnPage}
              offPageCount={selected.size - selectedOrdersOnPage.length}
              returnedQty={returnedQty}
              onChange={(itemId, qty) =>
                setReturnedQty((prev) => ({ ...prev, [itemId]: qty }))
              }
            />
          )}
        </div>
      )}

      {orders.length === 0 && (
        <p className="rounded-xl border border-neutral-200 bg-white p-6 text-sm text-neutral-500">
          No orders found.
        </p>
      )}

      {orders.length > 0 && (
        <div className="flex flex-col gap-3 md:hidden">
          {orders.map((order) => (
            <OrderCard
              key={order.id}
              order={order}
              checked={selected.has(order.id)}
              onToggle={() => toggleOne(order.id)}
              onOpen={() =>
                navigate({
                  to: '/admin/orders/$orderId',
                  params: { orderId: order.id },
                })
              }
            />
          ))}
        </div>
      )}

      <div className={`${tableWrapperClassName} hidden md:block`}>
        {orders.length === 0 ? (
          <p className="p-6 text-sm text-neutral-500">No orders found.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={`${tableHeadClassName} w-8`}>
                    <input
                      type="checkbox"
                      checked={selected.size === orders.length}
                      onChange={toggleAll}
                    />
                  </th>
                  <th className={`${tableHeadClassName} w-24`}>Order</th>
                  <th className={`${tableHeadClassName} w-28`}>Date</th>
                  <th className={tableHeadClassName}>Customer</th>
                  <th className={tableHeadClassName}>Channel</th>
                  <th className={`${tableHeadClassName} text-right`}>Total</th>
                  <th className={tableHeadClassName}>Payment status</th>
                  <th className={tableHeadClassName}>Fulfillment status</th>
                  <th className={`${tableHeadClassName} text-right`}>Items</th>
                  <th className={tableHeadClassName}>Delivery status</th>
                  <th className={tableHeadClassName}>Delivery method</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => {
                  const latestPayment = [...order.payments]
                    .sort((a, b) => b.created_at.localeCompare(a.created_at))
                    .at(0)
                  const shipment = order.shipments.at(0)
                  const itemCount = order.order_items.reduce(
                    (sum, i) => sum + i.quantity,
                    0,
                  )
                  const address =
                    order.shipping_address as unknown as OrderShippingAddress
                  const zone =
                    address.country && address.country !== 'PH'
                      ? 'International'
                      : ZONE_LABELS[shippingZoneForRegion(address.region)]
                  const isOpen = openItemsFor === order.id

                  return (
                    <tr
                      key={order.id}
                      onClick={() =>
                        navigate({
                          to: '/admin/orders/$orderId',
                          params: { orderId: order.id },
                        })
                      }
                      className={
                        order.status === 'cancelled'
                          ? `${tableRowClassName} cursor-pointer opacity-60 line-through decoration-2`
                          : `${tableRowClassName} cursor-pointer`
                      }
                    >
                      <td
                        className={tableCellClassName}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={selected.has(order.id)}
                          onChange={() => toggleOne(order.id)}
                        />
                      </td>
                      <td
                        className={tableCellClassName}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Link
                          to="/admin/orders/$orderId"
                          params={{ orderId: order.id }}
                          className="font-medium text-neutral-900 hover:underline"
                        >
                          {order.order_number}
                        </Link>
                        {order.has_pre_order_items && (
                          <span
                            title={
                              order.pre_order_ready_at
                                ? 'Pre-order — stock arrived, ready to fulfill'
                                : 'Pre-order — waiting on stock'
                            }
                            className={`ml-2 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                              order.pre_order_ready_at
                                ? 'bg-green-100 text-green-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            Pre-Order
                          </span>
                        )}
                      </td>
                      <td
                        className={`${tableCellClassName} text-neutral-500 whitespace-nowrap`}
                      >
                        <p>
                          {new Date(order.placed_at).toLocaleDateString(
                            'en-US',
                            { month: 'short', day: 'numeric' },
                          )}
                        </p>
                        <p className="text-xs text-neutral-400">
                          {new Date(order.placed_at).toLocaleTimeString(
                            'en-US',
                            { hour: 'numeric', minute: '2-digit' },
                          )}
                        </p>
                      </td>
                      <td className={`${tableCellClassName} text-neutral-500`}>
                        {order.customer.full_name ?? order.customer.email}
                      </td>
                      <td className={`${tableCellClassName} text-neutral-500`}>
                        <p>{SOURCE_LABELS[order.source]}</p>
                        {order.external_order_id && (
                          <p className="text-xs text-neutral-400">
                            {order.external_order_id}
                          </p>
                        )}
                      </td>
                      <td
                        className={`${tableCellClassName} text-right font-medium`}
                      >
                        {formatCentsAsPHP(order.total_cents)}
                      </td>
                      <td className={tableCellClassName}>
                        {order.gift_card_cents > 0 && (
                          <Badge tone="neutral">Gift card</Badge>
                        )}
                        {order.is_cod ? (
                          <Badge tone="neutral">Cash on Delivery</Badge>
                        ) : latestPayment ? (
                          <StatusBadge
                            status={latestPayment.status}
                            kind="payment"
                          />
                        ) : (
                          <span className="text-neutral-400">—</span>
                        )}
                      </td>
                      <td className={tableCellClassName}>
                        {order.status === 'cancelled' &&
                        order.cancellation_reason &&
                        order.cancellation_reason in
                          CANCELLATION_REASON_LABELS ? (
                          <Badge tone="critical">
                            {
                              CANCELLATION_REASON_LABELS[
                                order.cancellation_reason as CancellationReason
                              ]
                            }
                          </Badge>
                        ) : (
                          <StatusBadge
                            status={shipment?.status ?? 'unfulfilled'}
                            kind="shipment"
                          />
                        )}
                      </td>
                      <td
                        className={`${tableCellClassName} relative text-right`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setOpenItemsFor(isOpen ? null : order.id)
                          }
                          className="text-neutral-700 underline decoration-dotted hover:text-neutral-950"
                        >
                          {itemCount}
                        </button>
                        {isOpen && (
                          <>
                            <button
                              type="button"
                              aria-label="Close"
                              onClick={() => setOpenItemsFor(null)}
                              className="fixed inset-0 z-10 cursor-default"
                            />
                            <div className="absolute top-full right-0 z-20 mt-1 w-80 rounded-lg border border-neutral-200 bg-white p-3 text-left shadow-lg">
                              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">
                                Items in {order.order_number}
                              </p>
                              <ul className="flex flex-col divide-y divide-neutral-100">
                                {order.order_items.map((item) => (
                                  <li
                                    key={item.id}
                                    className="flex items-center gap-2.5 py-1.5 text-sm"
                                  >
                                    {item.image_url ? (
                                      <img
                                        src={item.image_url}
                                        alt=""
                                        className="h-10 w-10 shrink-0 rounded-md border border-neutral-200 object-cover"
                                      />
                                    ) : (
                                      <div className="h-10 w-10 shrink-0 rounded-md border border-neutral-200 bg-neutral-50" />
                                    )}
                                    <div className="min-w-0 flex-1">
                                      <p className="truncate font-medium text-neutral-900">
                                        {item.product_name_snapshot}
                                        {!item.variant_id && (
                                          <span className="ml-1 font-normal text-amber-600">
                                            (Not Connected)
                                          </span>
                                        )}
                                      </p>
                                      <div className="flex items-center justify-between text-neutral-500">
                                        <span>
                                          {item.variant_label_snapshot ?? '—'}
                                        </span>
                                        <span>× {item.quantity}</span>
                                      </div>
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          </>
                        )}
                      </td>
                      <td className={tableCellClassName}>
                        {shipment?.tracking_number ? (
                          <div
                            className="max-w-[140px] truncate"
                            title={shipment.tracking_number}
                          >
                            {shipment.tracking_number.startsWith('http') ? (
                              <a
                                href={shipment.tracking_number}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-600 hover:underline"
                              >
                                {shipment.tracking_number}
                              </a>
                            ) : (
                              shipment.tracking_number
                            )}
                          </div>
                        ) : (
                          <span className="text-neutral-400">—</span>
                        )}
                      </td>
                      <td className={`${tableCellClassName} text-neutral-500`}>
                        {zone}
                        {BRAND_LABELS[order.brand] &&
                          order.brand !== 'spades' && (
                            <span className="ml-1">
                              · {BRAND_LABELS[order.brand]}
                            </span>
                          )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {total > 0 && (
        <div className="mt-4 flex items-center justify-between text-sm text-neutral-500">
          <p>
            Showing {rangeStartIndex}–{rangeEndIndex} of {total}
          </p>
          <div className="flex items-center gap-2">
            <Link
              to="/admin/orders"
              from={Route.fullPath}
              search={(prev) => ({ ...prev, page: page - 1 })}
              aria-disabled={page <= 1}
              className={`${buttonSecondaryClassName} inline-flex items-center gap-1 ${page <= 1 ? 'pointer-events-none opacity-40' : ''}`}
            >
              <ChevronLeft size={14} />
              Previous
            </Link>
            <span className="text-xs text-neutral-400">
              Page {page} of {totalPages}
            </span>
            <Link
              to="/admin/orders"
              from={Route.fullPath}
              search={(prev) => ({ ...prev, page: page + 1 })}
              aria-disabled={page >= totalPages}
              className={`${buttonSecondaryClassName} inline-flex items-center gap-1 ${page >= totalPages ? 'pointer-events-none opacity-40' : ''}`}
            >
              Next
              <ChevronRight size={14} />
            </Link>
          </div>
        </div>
      )}
    </div>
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
      className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${colorClass}`}
    >
      {value > 0 ? '+' : ''}
      {value}%
    </span>
  )
}

/** Failed delivery: staff tick each item the courier actually brought
 *  back. 3PL couriers sometimes keep items on the return trip, so nothing
 *  is assumed returned — unticked items are recorded as missing and are
 *  not restocked. */
function ReturnedItemsChecklist({
  orders,
  offPageCount,
  returnedQty,
  onChange,
}: {
  orders: OrderWithCustomer[]
  offPageCount: number
  returnedQty: Record<string, number>
  onChange: (itemId: string, qty: number) => void
}) {
  const allItems = orders.flatMap((o) => o.order_items)
  const missingUnits = allItems.reduce(
    (sum, item) => sum + item.quantity - (returnedQty[item.id] ?? 0),
    0,
  )
  return (
    <div className="w-full rounded-lg border border-amber-200 bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-neutral-800">
          Check the items the courier returned
        </p>
        <span
          className={`text-xs font-medium ${missingUnits > 0 ? 'text-red-600' : 'text-green-700'}`}
        >
          {missingUnits > 0
            ? `${missingUnits} item${missingUnits === 1 ? '' : 's'} not returned`
            : 'All items returned'}
        </span>
      </div>
      <p className="mb-3 text-xs text-neutral-500">
        Unchecked items are recorded as missing and won&apos;t be restocked.
      </p>
      <div className="flex flex-col gap-3">
        {orders.map((order) => {
          const allReturned = order.order_items.every(
            (item) => (returnedQty[item.id] ?? 0) >= item.quantity,
          )
          return (
            <div key={order.id}>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-neutral-600">
                  {order.order_number}
                </span>
                <button
                  type="button"
                  className="text-xs text-neutral-500 underline hover:text-neutral-800"
                  onClick={() => {
                    for (const item of order.order_items) {
                      onChange(item.id, allReturned ? 0 : item.quantity)
                    }
                  }}
                >
                  {allReturned ? 'Uncheck all' : 'All returned'}
                </button>
              </div>
              <ul className="flex flex-col divide-y divide-neutral-100 rounded-md border border-neutral-100">
                {order.order_items.map((item) => {
                  const returned = returnedQty[item.id] ?? 0
                  return (
                    <li
                      key={item.id}
                      className="flex items-center gap-2.5 px-2 py-1.5 text-sm"
                    >
                      <input
                        type="checkbox"
                        aria-label={`Returned: ${item.product_name_snapshot}`}
                        checked={returned > 0}
                        onChange={(e) =>
                          onChange(
                            item.id,
                            e.target.checked ? item.quantity : 0,
                          )
                        }
                      />
                      {item.image_url ? (
                        <img
                          src={item.image_url}
                          alt=""
                          className="h-9 w-9 shrink-0 rounded-md border border-neutral-200 object-cover"
                        />
                      ) : (
                        <div className="h-9 w-9 shrink-0 rounded-md border border-neutral-200 bg-neutral-50" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-neutral-900">
                          {item.product_name_snapshot}
                        </p>
                        <p className="text-xs text-neutral-500">
                          {item.variant_label_snapshot ?? '—'}
                        </p>
                      </div>
                      {item.quantity > 1 ? (
                        <label className="flex items-center gap-1 text-xs text-neutral-600">
                          <select
                            value={returned}
                            onChange={(e) =>
                              onChange(item.id, Number(e.target.value))
                            }
                            className="rounded border border-neutral-300 px-1 py-0.5"
                          >
                            {Array.from(
                              { length: item.quantity + 1 },
                              (_, n) => (
                                <option key={n} value={n}>
                                  {n}
                                </option>
                              ),
                            )}
                          </select>
                          of {item.quantity} returned
                        </label>
                      ) : (
                        <span
                          className={`text-xs ${returned > 0 ? 'text-green-700' : 'text-red-600'}`}
                        >
                          {returned > 0 ? 'Returned' : 'Missing'}
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        })}
      </div>
      {offPageCount > 0 && (
        <p className="mt-2 text-xs text-amber-700">
          {offPageCount} selected order{offPageCount === 1 ? ' is' : 's are'} on
          another page; {offPageCount === 1 ? 'its' : 'their'} items will be
          treated as fully returned.
        </p>
      )}
    </div>
  )
}
