import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import {
  daysAgo,
  previousPeriod,
  reportLocalDateKey,
  reportRangeToUtcBounds,
  storeLocalDateKey,
  storeLocalHourKey,
  storeLocalMonthKey,
  storeRangeToUtcBounds,
} from '#/lib/utils/date-range'
import type { ReportTimezone } from '#/lib/utils/date-range'
import { chunkArray, fetchAllRows } from '#/lib/utils/paginate'
import { isRtsOrder, isShopeeShippedCancel } from '#/lib/admin/returned-items'
import { shippedBeforeCancelIds } from '#/server/admin/returned-items'
import { createTtlCache } from '#/lib/utils/cache'
import { getMetaCampaignSpendCents } from '#/server/integrations/windsor/client'
import { STOREFRONT_BRANDS } from '#/lib/validation/admin/storefront-sections'
import { collectionRuleSchema, matchesRules } from '#/lib/collections/rules'
import type {
  OrderCancellationReason,
  OrderSource,
  OrderStatus,
} from '#/types/entities'

const VOID_STATUSES = new Set(['cancelled', 'failed'])
const ORDER_ID_CHUNK_SIZE = 200
const ANALYTICS_CACHE_TTL_MS = 2 * 60_000

/**
 * Whether an order's shipping fee is part of the sale for Gross Sales
 * purposes. Online Store (storefront/admin) bills shipping directly to the
 * buyer as part of the order total, so it belongs in gross sales. TikTok
 * Shop/Shopee/Lazada shipping is arranged and billed by the platform itself
 * — it's not revenue we ever see a cut of — so it's excluded there, per the
 * seller's confirmed formula (Online Store: item amount + shipping = gross
 * sales; marketplaces: item amount only = gross sales).
 */
const GROSS_SALES_INCLUDES_SHIPPING = new Set<OrderSource>([
  'storefront',
  'admin',
])

/**
 * Gross Sales for one order: total item amount (orders.subtotal_cents,
 * always pre-discount — see NormalizedOrder.subtotalCents for how
 * marketplace imports populate this the same way storefront checkout does),
 * plus shipping only where the channel bills it as part of the sale.
 */
function grossSalesCentsForOrder(order: {
  source: OrderSource
  subtotal_cents: number
  shipping_cents: number
}): number {
  return GROSS_SALES_INCLUDES_SHIPPING.has(order.source)
    ? order.subtotal_cents + order.shipping_cents
    : order.subtotal_cents
}

export interface ChannelSales {
  source: OrderSource
  grossSalesCents: number
  discountCents: number
  netSalesCents: number
  costOfGoodsCents: number
  /** Marketplace commission/service/transaction fees + withholding tax Shopee/
   *  TikTok Shop deduct from the payout (orders.platform_fees_cents, captured
   *  from each platform's own escrow/order-income API at sync time — see
   *  sync-engine.ts). Always 0 for storefront/admin orders, which have no
   *  such fee. */
  platformFeesCents: number
  netProfitCents: number
  marginPct: number | null
  orderCount: number
}

export interface ProfitDailyPoint {
  date: string
  grossSalesCents: number
  costOfGoodsCents: number
  platformFeesCents: number
  netProfitCents: number
  marginPct: number | null
}

export interface SalesByChannelResult {
  range: { from: string; to: string }
  channels: ChannelSales[]
  totals: {
    grossSalesCents: number
    discountCents: number
    netSalesCents: number
    costOfGoodsCents: number
    platformFeesCents: number
    netProfitCents: number
    marginPct: number | null
    orderCount: number
  }
  daily: ProfitDailyPoint[]
  previous: {
    channels: ChannelSales[]
    totals: {
      grossSalesCents: number
      discountCents: number
      netSalesCents: number
      costOfGoodsCents: number
      platformFeesCents: number
      netProfitCents: number
      marginPct: number | null
      orderCount: number
    }
    daily: ProfitDailyPoint[]
  } | null
}

/**
 * Computes gross sales, COGS, and net profit per channel for a date range.
 * Avoids embedded-relation selects (orders/order_items/product_variants
 * joined in one query) since orders' Relationships metadata is empty in
 * database.types.ts, which breaks TypeScript's inference for that shape —
 * see the same workaround already used throughout src/server/admin/orders.ts.
 * Instead this does three flat queries and joins them in memory.
 */
/** Exported only so api/cron/sync-gross-profit-to-sheet.ts can reuse the
 *  exact same figure the admin Profit page's "Gross Profit" card shows
 *  (getSalesByChannel's own totals.netProfitCents) without going through
 *  that server fn's requireStaff() — a cron trigger has no staff session to
 *  authenticate with, same reasoning computeOrderProfitTotals etc. stay
 *  unexported and every other cron route in this codebase talks to the
 *  admin Supabase client directly instead of calling a staff-gated
 *  server fn. */
export async function computeChannelSales(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  from: string,
  to: string,
  channelFilter: OrderSource | undefined,
  brandFilter: string | undefined,
  tz: ReportTimezone = 'ph',
): Promise<{
  channels: ChannelSales[]
  totals: ChannelSales
  daily: ProfitDailyPoint[]
}> {
  const { start: rangeStart, end: rangeEnd } = reportRangeToUtcBounds(
    from,
    to,
    tz,
  )

  const orders = await fetchAllRows((offset) => {
    let orderQuery = admin
      .from('orders')
      .select(
        'id, source, subtotal_cents, discount_cents, shipping_cents, platform_fees_cents, status, placed_at',
      )
      .gte('placed_at', rangeStart)
      .lte('placed_at', rangeEnd)
      .range(offset, offset + 999)
    if (channelFilter) orderQuery = orderQuery.eq('source', channelFilter)
    if (brandFilter) orderQuery = orderQuery.eq('brand', brandFilter)
    return orderQuery
  })

  const liveOrders = orders.filter((o) => !VOID_STATUSES.has(o.status))
  const orderIds = liveOrders.map((o) => o.id)

  // A marketplace return (buyer-initiated, tracked in `returns` rather than
  // by flipping the order's own status — see sync-engine.ts's comment on
  // why full-order status isn't used, since a return can be partial) still
  // shows the order's original total_cents unless the refunded amount is
  // subtracted back out here. Neither this nor the order_items fetch below
  // depends on the other — both only need orderIds — so they run
  // concurrently instead of one after the other.
  //
  // order_items outnumbers orders (most orders have multiple line items),
  // so this table crosses the 1000-row cap before orders itself does — the
  // select's own row cap is the risk within each chunk, which is why this
  // still wraps every chunk in fetchAllRows. The chunking itself guards
  // against a different limit: a wide date range can produce enough order
  // ids that a single .in('order_id', orderIds) query string gets rejected
  // outright (same failure mode fixed on the customers page).
  const [refundChunks, itemChunks] = await Promise.all([
    Promise.all(
      chunkArray(orderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('order_financial_refunds')
            .select('order_id, refund_amount_cents')
            .eq('status', 'refunded')
            .in('order_id', ids)
            .range(offset, offset + 999),
        ),
      ),
    ),
    Promise.all(
      chunkArray(orderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('order_items')
            .select('order_id, variant_id, quantity')
            .in('order_id', ids)
            .range(offset, offset + 999),
        ),
      ),
    ),
  ])
  const refundByOrderId = new Map<string, number>()
  for (const ret of refundChunks.flat()) {
    const current = refundByOrderId.get(ret.order_id) ?? 0
    refundByOrderId.set(ret.order_id, current + (ret.refund_amount_cents ?? 0))
  }
  const items = itemChunks.flat()

  const variantIds = Array.from(
    new Set(
      items.map((i) => i.variant_id).filter((v): v is string => v !== null),
    ),
  )
  // Chunked for the same reason as orderIds above — a wide date range can
  // pull in enough distinct variant ids that a single .in('id', variantIds)
  // query string exceeds Node's ~16KB HTTP header limit outright.
  const variantChunks = await Promise.all(
    chunkArray(variantIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
      admin.from('product_variants').select('id, cost_cents').in('id', ids),
    ),
  )
  for (const chunk of variantChunks) {
    if (chunk.error) throw chunk.error
  }
  const costByVariantId = new Map(
    variantChunks
      .flatMap((chunk) => chunk.data ?? [])
      .map((v) => [v.id, v.cost_cents]),
  )

  const cogsByOrderId = new Map<string, number>()
  for (const item of items) {
    const cost = item.variant_id
      ? (costByVariantId.get(item.variant_id) ?? 0)
      : 0
    const current = cogsByOrderId.get(item.order_id) ?? 0
    cogsByOrderId.set(item.order_id, current + cost * item.quantity)
  }

  const bySource = new Map<
    OrderSource,
    {
      grossSalesCents: number
      discountCents: number
      refundCents: number
      costOfGoodsCents: number
      platformFeesCents: number
      orderCount: number
    }
  >()
  for (const order of liveOrders) {
    const bucket = bySource.get(order.source) ?? {
      grossSalesCents: 0,
      discountCents: 0,
      refundCents: 0,
      costOfGoodsCents: 0,
      platformFeesCents: 0,
      orderCount: 0,
    }
    bucket.grossSalesCents += grossSalesCentsForOrder(order)
    bucket.discountCents += order.discount_cents
    bucket.refundCents += refundByOrderId.get(order.id) ?? 0
    bucket.costOfGoodsCents += cogsByOrderId.get(order.id) ?? 0
    bucket.platformFeesCents += order.platform_fees_cents
    bucket.orderCount += 1
    bySource.set(order.source, bucket)
  }

  const channels: ChannelSales[] = Array.from(bySource.entries())
    .map(([source, b]) => {
      const netSalesCents = b.grossSalesCents - b.discountCents - b.refundCents
      const netProfitCents =
        netSalesCents - b.costOfGoodsCents - b.platformFeesCents
      return {
        source,
        grossSalesCents: b.grossSalesCents,
        discountCents: b.discountCents,
        netSalesCents,
        costOfGoodsCents: b.costOfGoodsCents,
        platformFeesCents: b.platformFeesCents,
        netProfitCents,
        marginPct:
          b.grossSalesCents > 0
            ? (netProfitCents / b.grossSalesCents) * 100
            : null,
        orderCount: b.orderCount,
      }
    })
    .sort((a, b) => b.grossSalesCents - a.grossSalesCents)

  const totalsRaw = channels.reduce(
    (sum, c) => ({
      grossSalesCents: sum.grossSalesCents + c.grossSalesCents,
      discountCents: sum.discountCents + c.discountCents,
      netSalesCents: sum.netSalesCents + c.netSalesCents,
      costOfGoodsCents: sum.costOfGoodsCents + c.costOfGoodsCents,
      platformFeesCents: sum.platformFeesCents + c.platformFeesCents,
      netProfitCents: sum.netProfitCents + c.netProfitCents,
      orderCount: sum.orderCount + c.orderCount,
    }),
    {
      grossSalesCents: 0,
      discountCents: 0,
      netSalesCents: 0,
      costOfGoodsCents: 0,
      platformFeesCents: 0,
      netProfitCents: 0,
      orderCount: 0,
    },
  )
  const totals: ChannelSales = {
    source: 'storefront',
    grossSalesCents: totalsRaw.grossSalesCents,
    discountCents: totalsRaw.discountCents,
    netSalesCents: totalsRaw.netSalesCents,
    costOfGoodsCents: totalsRaw.costOfGoodsCents,
    platformFeesCents: totalsRaw.platformFeesCents,
    netProfitCents: totalsRaw.netProfitCents,
    marginPct:
      totalsRaw.grossSalesCents > 0
        ? (totalsRaw.netProfitCents / totalsRaw.grossSalesCents) * 100
        : null,
    orderCount: totalsRaw.orderCount,
  }

  // Bucketed by day so days with zero orders still show up as a zero point
  // rather than being missing from the chart entirely.
  const dailyMap = new Map<
    string,
    {
      grossSalesCents: number
      discountCents: number
      refundCents: number
      costOfGoodsCents: number
      platformFeesCents: number
    }
  >()
  for (
    const d = new Date(`${from}T00:00:00Z`);
    d <= new Date(`${to}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    dailyMap.set(d.toISOString().slice(0, 10), {
      grossSalesCents: 0,
      discountCents: 0,
      refundCents: 0,
      costOfGoodsCents: 0,
      platformFeesCents: 0,
    })
  }
  for (const order of liveOrders) {
    const key = reportLocalDateKey(order.placed_at, tz)
    const bucket = dailyMap.get(key)
    if (!bucket) continue
    bucket.grossSalesCents += grossSalesCentsForOrder(order)
    bucket.discountCents += order.discount_cents
    bucket.refundCents += refundByOrderId.get(order.id) ?? 0
    bucket.costOfGoodsCents += cogsByOrderId.get(order.id) ?? 0
    bucket.platformFeesCents += order.platform_fees_cents
  }
  const daily: ProfitDailyPoint[] = Array.from(dailyMap.entries()).map(
    ([date, b]) => {
      const netProfitCents =
        b.grossSalesCents -
        b.discountCents -
        b.refundCents -
        b.costOfGoodsCents -
        b.platformFeesCents
      return {
        date,
        grossSalesCents: b.grossSalesCents,
        costOfGoodsCents: b.costOfGoodsCents,
        platformFeesCents: b.platformFeesCents,
        netProfitCents,
        marginPct:
          b.grossSalesCents > 0
            ? (netProfitCents / b.grossSalesCents) * 100
            : null,
      }
    },
  )

  return { channels, totals, daily }
}

export interface CancelledReturnsResult {
  range: { from: string; to: string }
  totalCancelled: number
  cancelledAmountCents: number
  /** Online Store "Failed Delivery" cancellations combined with TikTok/
   *  Shopee returns — different mechanisms recording the same underlying
   *  event (a parcel that came back instead of reaching the buyer). */
  failedDeliveryOrReturn: {
    total: number
    failedDeliveryCount: number
    failedDeliveryAmountCents: number
    marketplaceReturnsCount: number
  }
  daily: { date: string; count: number }[]
  previousDaily: { date: string; count: number }[]
  byReason: { reason: OrderCancellationReason | 'unspecified'; count: number }[]
  byChannel: { source: OrderSource; count: number }[]
  /** Same reason breakdown as byReason, but scoped to one channel at a time
   *  — powers the per-channel "cancellation reason" sections on the admin
   *  page, since byReason/byChannel alone can't answer "why is TikTok
   *  cancelling orders" on their own. */
  byChannelAndReason: {
    source: OrderSource
    total: number
    byReason: {
      reason: OrderCancellationReason | 'unspecified'
      count: number
    }[]
  }[]
  returns: {
    totalCount: number
    totalRefundCents: number
    byChannel: { source: OrderSource; count: number }[]
  }
  /** Full row-level detail behind byReason/byChannel/byChannelAndReason,
   *  for the admin page's click-a-bar-to-see-its-orders drill-down —
   *  filtered client-side rather than round-tripping per click. */
  cancelledOrdersList: {
    id: string
    orderNumber: string
    source: OrderSource
    reason: OrderCancellationReason | 'unspecified'
    cancelledAt: string | null
    totalCents: number
    customerName: string
    items: {
      productName: string
      variantLabel: string | null
      quantity: number
    }[]
  }[]
  returnsList: {
    id: string
    orderId: string
    orderNumber: string
    source: OrderSource | null
    refundAmountCents: number
    requestedAt: string
    customerName: string
  }[]
  /** Orders cancelled/returned within the selected range whose original
   *  placed_at falls in an earlier store-local calendar month than the
   *  cancellation/return itself — e.g. ordered in August, cancelled in
   *  September. These are already counted in totalCancelled/returns above
   *  (both are scoped by cancelled_at/requested_at, not placed_at), this
   *  is just the subset flagged separately since a month-crossing
   *  cancellation is easy to miss when reconciling a given month's sales
   *  against that same month's cancellations alone. */
  crossPeriod: {
    cancelledCount: number
    cancelledAmountCents: number
    returnsCount: number
    returnsRefundCents: number
    orders: {
      id: string
      orderId: string
      orderNumber: string
      source: OrderSource | null
      kind: 'cancelled' | 'returned'
      placedAt: string
      eventAt: string
      amountCents: number
      customerName: string
    }[]
  }
}

async function computeCancelledAndReturns(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  from: string,
  to: string,
  channelFilter: OrderSource | undefined,
): Promise<CancelledReturnsResult> {
  const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(from, to)

  // Neither of these depends on the other (different table, different date
  // column) — run concurrently rather than one after another.
  const [cancelledOrders, returnsRaw] = await Promise.all([
    fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select(
          'id, order_number, source, cancellation_reason, cancelled_at, placed_at, total_cents, customer:customers(full_name, email), items:order_items(product_name_snapshot, variant_label_snapshot, quantity)',
        )
        .eq('status', 'cancelled')
        .gte('cancelled_at', rangeStart)
        .lte('cancelled_at', rangeEnd)
        .range(offset, offset + 999)
      if (channelFilter) query = query.eq('source', channelFilter)
      return query
    }),
    fetchAllRows((offset) =>
      admin
        .from('returns')
        .select('id, order_id, refund_amount_cents, requested_at')
        .gte('requested_at', rangeStart)
        .lte('requested_at', rangeEnd)
        .range(offset, offset + 999),
    ),
  ])

  // A single-day range (e.g. "Today") gets bucketed by hour instead of by
  // day — see the same treatment in dashboard.ts's getDashboardAnalytics.
  const isSingleDay = from === to
  const bucketKey = (iso: string) =>
    isSingleDay ? storeLocalHourKey(iso) : storeLocalDateKey(iso)

  const dailyMap = new Map<string, number>()
  if (isSingleDay) {
    for (let hour = 0; hour < 24; hour++) {
      dailyMap.set(`${from}T${String(hour).padStart(2, '0')}`, 0)
    }
  } else {
    for (
      const d = new Date(`${from}T00:00:00Z`);
      d <= new Date(`${to}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1)
    ) {
      dailyMap.set(d.toISOString().slice(0, 10), 0)
    }
  }
  const byReasonMap = new Map<OrderCancellationReason | 'unspecified', number>()
  const byChannelMap = new Map<OrderSource, number>()
  const byChannelAndReasonMap = new Map<
    OrderSource,
    Map<OrderCancellationReason | 'unspecified', number>
  >()

  let cancelledAmountCents = 0
  let failedDeliveryAmountCents = 0
  for (const order of cancelledOrders) {
    if (order.cancelled_at) {
      const key = bucketKey(order.cancelled_at)
      dailyMap.set(key, (dailyMap.get(key) ?? 0) + 1)
    }
    const reasonKey = order.cancellation_reason ?? 'unspecified'
    byReasonMap.set(reasonKey, (byReasonMap.get(reasonKey) ?? 0) + 1)
    byChannelMap.set(order.source, (byChannelMap.get(order.source) ?? 0) + 1)

    const channelReasons = byChannelAndReasonMap.get(order.source) ?? new Map()
    channelReasons.set(reasonKey, (channelReasons.get(reasonKey) ?? 0) + 1)
    byChannelAndReasonMap.set(order.source, channelReasons)

    cancelledAmountCents += order.total_cents
    if (order.source === 'storefront' && reasonKey === 'failed_delivery') {
      failedDeliveryAmountCents += order.total_cents
    }
  }

  const returnOrderIds = Array.from(new Set(returnsRaw.map((r) => r.order_id)))
  const returnOrders =
    returnOrderIds.length > 0
      ? await fetchAllRows((offset) =>
          admin
            .from('orders')
            .select(
              'id, order_number, source, placed_at, customer:customers(full_name, email)',
            )
            .in('id', returnOrderIds)
            .range(offset, offset + 999),
        )
      : []
  const sourceByOrderId = new Map(returnOrders.map((o) => [o.id, o.source]))
  const returnOrderById = new Map(returnOrders.map((o) => [o.id, o]))

  // Returns aren't tied to `orders.source` directly (see the join above),
  // so the channel filter has to be applied after that lookup rather than
  // as a query predicate.
  const returns = channelFilter
    ? returnsRaw.filter(
        (r) => sourceByOrderId.get(r.order_id) === channelFilter,
      )
    : returnsRaw

  const returnsByChannelMap = new Map<OrderSource, number>()
  let totalRefundCents = 0
  for (const ret of returns) {
    totalRefundCents += ret.refund_amount_cents ?? 0
    const source = sourceByOrderId.get(ret.order_id)
    if (source) {
      returnsByChannelMap.set(
        source,
        (returnsByChannelMap.get(source) ?? 0) + 1,
      )
    }
  }

  // A storefront order cancelled for failed delivery and a TikTok/Shopee
  // return are the same real-world event from the business's point of
  // view — a parcel that didn't reach the buyer and came back — just
  // recorded through two different mechanisms (a cancellation reason vs.
  // a marketplace return sync). Combined here so the two don't read as
  // unrelated numbers.
  const failedDeliveryCount =
    byChannelAndReasonMap.get('storefront')?.get('failed_delivery') ?? 0
  const marketplaceReturnsCount =
    (returnsByChannelMap.get('tiktok_shop') ?? 0) +
    (returnsByChannelMap.get('shopee') ?? 0)

  const cancelledOrdersList = cancelledOrders.map((order) => ({
    id: order.id,
    orderNumber: order.order_number,
    source: order.source,
    reason: order.cancellation_reason ?? ('unspecified' as const),
    cancelledAt: order.cancelled_at,
    totalCents: order.total_cents,
    customerName: order.customer.full_name ?? order.customer.email,
    items: order.items.map((item) => ({
      productName: item.product_name_snapshot,
      variantLabel: item.variant_label_snapshot,
      quantity: item.quantity,
    })),
  }))

  const returnsList = returns.map((ret) => {
    const order = returnOrderById.get(ret.order_id)
    return {
      id: ret.id,
      orderId: ret.order_id,
      orderNumber: order?.order_number ?? '—',
      source: order?.source ?? null,
      refundAmountCents: ret.refund_amount_cents ?? 0,
      requestedAt: ret.requested_at,
      customerName:
        order?.customer.full_name ?? order?.customer.email ?? 'Guest',
    }
  })

  const crossPeriodCancelled = cancelledOrders.filter(
    (order) =>
      order.cancelled_at &&
      storeLocalMonthKey(order.placed_at) !==
        storeLocalMonthKey(order.cancelled_at),
  )
  const crossPeriodReturns = returns.filter((ret) => {
    const order = returnOrderById.get(ret.order_id)
    return (
      order &&
      storeLocalMonthKey(order.placed_at) !==
        storeLocalMonthKey(ret.requested_at)
    )
  })
  const crossPeriod: CancelledReturnsResult['crossPeriod'] = {
    cancelledCount: crossPeriodCancelled.length,
    cancelledAmountCents: crossPeriodCancelled.reduce(
      (sum, o) => sum + o.total_cents,
      0,
    ),
    returnsCount: crossPeriodReturns.length,
    returnsRefundCents: crossPeriodReturns.reduce(
      (sum, r) => sum + (r.refund_amount_cents ?? 0),
      0,
    ),
    orders: [
      ...crossPeriodCancelled.map((order) => ({
        id: order.id,
        orderId: order.id,
        orderNumber: order.order_number,
        source: order.source,
        kind: 'cancelled' as const,
        placedAt: order.placed_at,
        eventAt: order.cancelled_at!,
        amountCents: order.total_cents,
        customerName: order.customer.full_name ?? order.customer.email,
      })),
      ...crossPeriodReturns.map((ret) => {
        const order = returnOrderById.get(ret.order_id)!
        return {
          id: ret.id,
          orderId: ret.order_id,
          orderNumber: order.order_number,
          source: order.source,
          kind: 'returned' as const,
          placedAt: order.placed_at,
          eventAt: ret.requested_at,
          amountCents: ret.refund_amount_cents ?? 0,
          customerName: order.customer.full_name ?? order.customer.email,
        }
      }),
    ].sort(
      (a, b) => new Date(b.eventAt).getTime() - new Date(a.eventAt).getTime(),
    ),
  }

  return {
    range: { from, to },
    totalCancelled: cancelledOrders.length,
    cancelledAmountCents,
    failedDeliveryOrReturn: {
      total: failedDeliveryCount + marketplaceReturnsCount,
      failedDeliveryCount,
      failedDeliveryAmountCents,
      marketplaceReturnsCount,
    },
    daily: Array.from(dailyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, count]) => ({
        date: isSingleDay
          ? new Date(`${key}:00:00`).toLocaleTimeString('en-US', {
              hour: 'numeric',
            })
          : key,
        count,
      })),
    previousDaily: [],
    byReason: Array.from(byReasonMap.entries())
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
    byChannel: Array.from(byChannelMap.entries())
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count),
    byChannelAndReason: Array.from(byChannelAndReasonMap.entries())
      .map(([source, reasonMap]) => ({
        source,
        total: Array.from(reasonMap.values()).reduce((a, b) => a + b, 0),
        byReason: Array.from(reasonMap.entries())
          .map(([reason, count]) => ({ reason, count }))
          .sort((a, b) => b.count - a.count),
      }))
      .sort((a, b) => b.total - a.total),
    returns: {
      totalCount: returns.length,
      totalRefundCents,
      byChannel: Array.from(returnsByChannelMap.entries())
        .map(([source, count]) => ({ source, count }))
        .sort((a, b) => b.count - a.count),
    },
    cancelledOrdersList,
    returnsList,
    crossPeriod,
  }
}

export const getCancelledAndReturns = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
      comparePrevious: z.boolean().default(false),
    }),
  )
  .handler(async ({ data }): Promise<CancelledReturnsResult> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const current = await computeCancelledAndReturns(
      admin,
      data.from,
      data.to,
      data.channel,
    )

    let previousDaily: CancelledReturnsResult['daily'] = []
    if (data.comparePrevious) {
      const prev = previousPeriod(data.from, data.to)
      const prevResult = await computeCancelledAndReturns(
        admin,
        prev.from,
        prev.to,
        data.channel,
      )
      previousDaily = prevResult.daily
    }

    return { ...current, previousDaily }
  })

// ============================================================================
// Return Intelligence — geographic/COD/financial return-RATE analytics,
// distinct from computeCancelledAndReturns above (which only counts, never
// rates). Business-logic decisions baked in here, from the Phase 1 audit:
//
// - "Matured" = delivered + rts + buyerReturn. Pre-shipment cancellations
//   (customer_request/out_of_stock/payment_expired, and the plain-cancel
//   slice of platform_cancelled) are excluded entirely from the
//   denominator — an order cancelled before it ever shipped never had a
//   chance to be delivered or fail delivery, so it doesn't belong in a
//   return-rate calculation either way.
// - "Returned" (the rate's numerator) = RTS failed delivery (parcel never
//   reached the buyer) UNION a completed (status='refunded') buyer-
//   initiated post-delivery return. "For Return" (requested/approved/
//   received, not yet refunded) is tracked separately as a pending/at-risk
//   count, never folded into the rate.
// - Online Store shipments are essentially never marked 'delivered' in this
//   system today (confirmed live: 1 of 3,386 non-cancelled storefront
//   shipments) — there's no proof-of-delivery step. An Online Store order
//   is instead treated as delivered once STOREFRONT_MATURITY_DAYS have
//   passed since placed_at with no cancellation/return — an inference, not
//   a captured fact, surfaced to staff as such rather than silently
//   presented as real delivery confirmation.
// - TikTok Shop's cancellation_detail = 'Package delivery failed' (a
//   platform_cancelled sub-case) is reclassified as RTS — TikTok has no
//   dedicated failed-delivery cancellation reason; this is the closest
//   real signal it provides. Shopee never populates cancellation_detail,
//   so Shopee RTS isn't separable from an ordinary buyer cancellation and
//   reads as 0 rather than being guessed.
// - Geography: Online Store's shipping_address carries real province/city/
//   barangay. TikTok Shop's `province` field is actually a PH region
//   ("Calabarzon") and its `city` field is actually a province ("Cavite")
//   — confirmed against the real list of 17 PH regions — so TikTok rows
//   are reported at province granularity using its own `city` field
//   (relabeled), never presented as true city-level data. Shopee's address
//   fields are always the literal string "****" (fully masked by its own
//   API) and are excluded from every geographic breakdown.
// ============================================================================

/** How long an Online Store order goes with no real delivery confirmation
 *  before it's inferred delivered — see this section's own top comment. */
const STOREFRONT_MATURITY_DAYS = 14

/** A clearly-labeled assumption, not a captured cost: no outbound/return
 *  shipping or packaging cost is tracked anywhere in the schema for the
 *  standard (non-Lalamove) courier flow that covers the overwhelming
 *  majority of orders. Shown in the UI with this same caveat rather than
 *  presented as a real figure. */
const ESTIMATED_RETURN_COST_PER_ORDER_CENTS = 15000

type ReturnOutcome =
  | 'delivered'
  | 'rts'
  | 'buyerReturn'
  | 'pendingReturn'
  | 'preShipmentCancel'
  | 'immature'

const MATURED_OUTCOMES = new Set<ReturnOutcome>([
  'delivered',
  'rts',
  'buyerReturn',
])
const RETURNED_OUTCOMES = new Set<ReturnOutcome>(['rts', 'buyerReturn'])

interface OrderOutcomeRow {
  id: string
  orderNumber: string
  customerName: string
  source: OrderSource
  placedAt: string
  totalCents: number
  isCod: boolean
  /** Province-granularity location, normalized per-channel — see this
   *  section's top comment. Null when the channel provides none (Shopee)
   *  or the field was blank on this order. */
  province: string | null
  /** True city-granularity — only ever populated for Online Store. */
  city: string | null
  outcome: ReturnOutcome
}

function classifyOrderOutcome(
  order: {
    status: OrderStatus
    cancellation_reason: OrderCancellationReason | null
    cancellation_detail: string | null
    placed_at: string
    source: OrderSource
  },
  shipmentStatus: string | null,
  returnStatuses: string[],
  nowMs: number,
): ReturnOutcome {
  if (order.status === 'cancelled') {
    const isRts =
      order.cancellation_reason === 'failed_delivery' ||
      (order.cancellation_reason === 'platform_cancelled' &&
        order.cancellation_detail === 'Package delivery failed')
    return isRts ? 'rts' : 'preShipmentCancel'
  }
  if (returnStatuses.includes('refunded')) return 'buyerReturn'
  if (
    returnStatuses.some((s) =>
      ['requested', 'approved', 'received'].includes(s),
    )
  ) {
    return 'pendingReturn'
  }
  if (shipmentStatus === 'delivered') return 'delivered'
  if (order.source === 'storefront') {
    const ageDays = (nowMs - new Date(order.placed_at).getTime()) / 86_400_000
    if (ageDays >= STOREFRONT_MATURITY_DAYS) return 'delivered'
  }
  return 'immature'
}

/** See this section's top comment on why TikTok's own `city`/`province`
 *  fields are relabeled rather than trusted at face value, and why Shopee
 *  is excluded outright. */
function resolveEffectiveLocation(
  source: OrderSource,
  address: Record<string, unknown>,
): { province: string | null; city: string | null } {
  const field = (key: string): string | null => {
    const v = address[key]
    const trimmed = typeof v === 'string' ? v.trim() : ''
    return trimmed && trimmed !== '****' ? trimmed : null
  }
  if (source === 'storefront' || source === 'admin') {
    return { province: field('province'), city: field('city') }
  }
  if (source === 'tiktok_shop') {
    return { province: field('city'), city: null }
  }
  return { province: null, city: null }
}

async function fetchOrderOutcomes(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  from: string,
  to: string,
  channelFilter: OrderSource | undefined,
  brandFilter: string | undefined,
): Promise<OrderOutcomeRow[]> {
  const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(from, to)

  const orders = await fetchAllRows((offset) => {
    let query = admin
      .from('orders')
      .select(
        'id, order_number, source, status, cancellation_reason, cancellation_detail, placed_at, total_cents, is_cod, shipping_address, customer:customers(full_name, email)',
      )
      .gte('placed_at', rangeStart)
      .lte('placed_at', rangeEnd)
      .range(offset, offset + 999)
    if (channelFilter) query = query.eq('source', channelFilter)
    if (brandFilter) query = query.eq('brand', brandFilter)
    return query
  })
  if (orders.length === 0) return []

  const orderIds = orders.map((o) => o.id)
  const [shipmentChunks, returnChunks] = await Promise.all([
    Promise.all(
      chunkArray(orderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('shipments')
            .select('order_id, status')
            .in('order_id', ids)
            .range(offset, offset + 999),
        ),
      ),
    ),
    Promise.all(
      chunkArray(orderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('returns')
            .select('order_id, status')
            .in('order_id', ids)
            .range(offset, offset + 999),
        ),
      ),
    ),
  ])
  // A storefront order's own shipment can in principle get more than one
  // row over its life (rare, but upsertShipment keys on order_id so this
  // shouldn't happen) — last one wins, consistent with "current state."
  const shipmentStatusByOrderId = new Map(
    shipmentChunks.flat().map((s) => [s.order_id, s.status]),
  )
  const returnStatusesByOrderId = new Map<string, string[]>()
  for (const r of returnChunks.flat()) {
    const list = returnStatusesByOrderId.get(r.order_id) ?? []
    list.push(r.status)
    returnStatusesByOrderId.set(r.order_id, list)
  }

  const nowMs = Date.now()
  return orders.map((order) => {
    const outcome = classifyOrderOutcome(
      order,
      shipmentStatusByOrderId.get(order.id) ?? null,
      returnStatusesByOrderId.get(order.id) ?? [],
      nowMs,
    )
    const { province, city } = resolveEffectiveLocation(
      order.source,
      order.shipping_address,
    )
    return {
      id: order.id,
      orderNumber: order.order_number,
      customerName: order.customer.full_name ?? order.customer.email,
      source: order.source,
      placedAt: order.placed_at,
      totalCents: order.total_cents,
      isCod: order.is_cod,
      province,
      city,
      outcome,
    }
  })
}

export interface ReturnIntelligenceKpis {
  totalOrders: number
  maturedOrders: number
  deliveredOrders: number
  returnedOrders: number
  rtsOrders: number
  buyerReturnOrders: number
  pendingReturnOrders: number
  preShipmentCancelOrders: number
  /** null when there are zero matured orders to divide by — never shown as 0%. */
  returnRatePct: number | null
  returnedSalesCents: number
  estimatedReturnCostCents: number
  avgReturnedOrderValueCents: number
  codMaturedOrders: number
  codReturnedOrders: number
  codReturnRatePct: number | null
  prepaidMaturedOrders: number
  prepaidReturnedOrders: number
  prepaidReturnRatePct: number | null
}

function computeKpis(outcomes: OrderOutcomeRow[]): ReturnIntelligenceKpis {
  const matured = outcomes.filter((o) => MATURED_OUTCOMES.has(o.outcome))
  const returned = matured.filter((o) => RETURNED_OUTCOMES.has(o.outcome))
  const cod = matured.filter((o) => o.isCod)
  const codReturned = cod.filter((o) => RETURNED_OUTCOMES.has(o.outcome))
  const prepaid = matured.filter((o) => !o.isCod)
  const prepaidReturned = prepaid.filter((o) =>
    RETURNED_OUTCOMES.has(o.outcome),
  )
  const returnedSalesCents = returned.reduce((sum, o) => sum + o.totalCents, 0)

  return {
    totalOrders: outcomes.length,
    maturedOrders: matured.length,
    deliveredOrders: outcomes.filter((o) => o.outcome === 'delivered').length,
    returnedOrders: returned.length,
    rtsOrders: outcomes.filter((o) => o.outcome === 'rts').length,
    buyerReturnOrders: outcomes.filter((o) => o.outcome === 'buyerReturn')
      .length,
    pendingReturnOrders: outcomes.filter((o) => o.outcome === 'pendingReturn')
      .length,
    preShipmentCancelOrders: outcomes.filter(
      (o) => o.outcome === 'preShipmentCancel',
    ).length,
    returnRatePct:
      matured.length > 0 ? (returned.length / matured.length) * 100 : null,
    returnedSalesCents,
    estimatedReturnCostCents:
      returned.length * ESTIMATED_RETURN_COST_PER_ORDER_CENTS,
    avgReturnedOrderValueCents:
      returned.length > 0
        ? Math.round(returnedSalesCents / returned.length)
        : 0,
    codMaturedOrders: cod.length,
    codReturnedOrders: codReturned.length,
    codReturnRatePct:
      cod.length > 0 ? (codReturned.length / cod.length) * 100 : null,
    prepaidMaturedOrders: prepaid.length,
    prepaidReturnedOrders: prepaidReturned.length,
    prepaidReturnRatePct:
      prepaid.length > 0
        ? (prepaidReturned.length / prepaid.length) * 100
        : null,
  }
}

export interface ReturnIntelligenceTrendPoint {
  date: string
  maturedOrders: number
  returnedOrders: number
  returnRatePct: number | null
  returnedSalesCents: number
}

function computeTrend(
  outcomes: OrderOutcomeRow[],
  from: string,
  to: string,
): ReturnIntelligenceTrendPoint[] {
  const byDay = new Map<string, OrderOutcomeRow[]>()
  for (
    const d = new Date(`${from}T00:00:00Z`);
    d <= new Date(`${to}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    byDay.set(d.toISOString().slice(0, 10), [])
  }
  for (const o of outcomes) {
    const key = storeLocalDateKey(o.placedAt)
    const list = byDay.get(key)
    if (list) list.push(o)
  }
  return Array.from(byDay.entries()).map(([date, dayOutcomes]) => {
    const kpis = computeKpis(dayOutcomes)
    return {
      date,
      maturedOrders: kpis.maturedOrders,
      returnedOrders: kpis.returnedOrders,
      returnRatePct: kpis.returnRatePct,
      returnedSalesCents: kpis.returnedSalesCents,
    }
  })
}

export type RiskLevel =
  'green' | 'yellow' | 'orange' | 'red' | 'insufficient_data'

function riskLevelFor(
  returnRatePct: number | null,
  maturedOrders: number,
  minMaturedSample: number,
): RiskLevel {
  if (returnRatePct === null || maturedOrders < minMaturedSample) {
    return 'insufficient_data'
  }
  if (returnRatePct >= 30) return 'red'
  if (returnRatePct >= 20) return 'orange'
  if (returnRatePct >= 10) return 'yellow'
  return 'green'
}

export interface ReturnIntelligenceLocationRow {
  location: string
  /** For a city row, which province it belongs to (null for a province
   *  row, or when the channel can't supply one — e.g. a TikTok province
   *  row has no finer breakdown available). */
  parentProvince: string | null
  totalOrders: number
  maturedOrders: number
  deliveredOrders: number
  returnedOrders: number
  pendingReturnOrders: number
  returnRatePct: number | null
  returnedSalesCents: number
  codMaturedOrders: number
  codReturnedOrders: number
  codReturnRatePct: number | null
  avgOrderValueCents: number
  estimatedReturnCostCents: number
  riskLevel: RiskLevel
}

function aggregateByLocation(
  outcomes: OrderOutcomeRow[],
  keyFn: (
    o: OrderOutcomeRow,
  ) => { location: string; parentProvince: string | null } | null,
  minMaturedSample: number,
): ReturnIntelligenceLocationRow[] {
  const buckets = new Map<string, OrderOutcomeRow[]>()
  const parentByLocation = new Map<string, string | null>()
  for (const o of outcomes) {
    const key = keyFn(o)
    if (!key) continue
    const list = buckets.get(key.location) ?? []
    list.push(o)
    buckets.set(key.location, list)
    parentByLocation.set(key.location, key.parentProvince)
  }

  return Array.from(buckets.entries()).map(([location, rows]) => {
    const kpis = computeKpis(rows)
    const totalSalesCents = rows.reduce((sum, o) => sum + o.totalCents, 0)
    return {
      location,
      parentProvince: parentByLocation.get(location) ?? null,
      totalOrders: rows.length,
      maturedOrders: kpis.maturedOrders,
      deliveredOrders: kpis.deliveredOrders,
      returnedOrders: kpis.returnedOrders,
      pendingReturnOrders: kpis.pendingReturnOrders,
      returnRatePct: kpis.returnRatePct,
      returnedSalesCents: kpis.returnedSalesCents,
      codMaturedOrders: kpis.codMaturedOrders,
      codReturnedOrders: kpis.codReturnedOrders,
      codReturnRatePct: kpis.codReturnRatePct,
      avgOrderValueCents:
        rows.length > 0 ? Math.round(totalSalesCents / rows.length) : 0,
      estimatedReturnCostCents: kpis.estimatedReturnCostCents,
      riskLevel: riskLevelFor(
        kpis.returnRatePct,
        kpis.maturedOrders,
        minMaturedSample,
      ),
    }
  })
}

export interface ReturnIntelligencePendingOrderRow {
  id: string
  orderNumber: string
  customerName: string
  source: OrderSource
  placedAt: string
  totalCents: number
}

export interface ReturnIntelligenceResult {
  range: { from: string; to: string }
  kpis: ReturnIntelligenceKpis
  previousKpis: ReturnIntelligenceKpis | null
  trend: ReturnIntelligenceTrendPoint[]
  /** Same shape as trend, aligned by index (day 1 of this period against
   *  day 1 of the equal-length prior period) — null when comparePrevious
   *  wasn't requested. */
  previousTrend: ReturnIntelligenceTrendPoint[] | null
  provinces: ReturnIntelligenceLocationRow[]
  cities: ReturnIntelligenceLocationRow[]
  /** Row-level detail behind kpis.pendingReturnOrders, for the "For Return
   *  / Pending RTS" card's click-to-drill-down in the admin UI. */
  pendingReturnOrdersList: ReturnIntelligencePendingOrderRow[]
  /** Surfaced in the UI as a small data-quality notice — see this
   *  section's top comment for the full reasoning behind each one. */
  dataNotes: string[]
}

const RETURN_INTELLIGENCE_DATA_NOTES = [
  'Online Store orders have almost no real "delivered" confirmation in this system — an order is inferred delivered once 14 days pass with no cancellation or return. Marketplace orders use the platform’s own delivered status, which is reliable.',
  'TikTok Shop RTS is inferred from a "Package delivery failed" cancellation detail; Shopee never provides this detail, so Shopee RTS reads as 0 rather than being guessed.',
  'Shopee hides buyer city/province/barangay entirely (always masked) and is excluded from every geographic breakdown below.',
  'TikTok Shop\'s own "province" field is actually a region and its "city" field is actually a province — shown here at province granularity using the corrected field, never as true city-level data.',
  'Estimated Return Cost is a flat assumption per returned order (no shipping/packaging cost is tracked in the system) — treat it as directional, not exact.',
]

const returnIntelligenceCache = createTtlCache<ReturnIntelligenceResult>(
  ANALYTICS_CACHE_TTL_MS,
)

export const getReturnIntelligence = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
      brand: z.string().optional(),
      comparePrevious: z.boolean().default(true),
      minMaturedSample: z.number().int().min(1).default(10),
    }),
  )
  .handler(async ({ data }): Promise<ReturnIntelligenceResult> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}|${data.channel ?? 'all'}|${data.brand ?? 'all'}|${data.comparePrevious}|${data.minMaturedSample}`
    const cached = returnIntelligenceCache.get(cacheKey)
    if (cached) return cached

    const admin = getSupabaseAdminClient()

    const outcomes = await fetchOrderOutcomes(
      admin,
      data.from,
      data.to,
      data.channel,
      data.brand,
    )

    let previousKpis: ReturnIntelligenceKpis | null = null
    let previousTrend: ReturnIntelligenceTrendPoint[] | null = null
    if (data.comparePrevious) {
      const prev = previousPeriod(data.from, data.to)
      const prevOutcomes = await fetchOrderOutcomes(
        admin,
        prev.from,
        prev.to,
        data.channel,
        data.brand,
      )
      previousKpis = computeKpis(prevOutcomes)
      previousTrend = computeTrend(prevOutcomes, prev.from, prev.to)
    }

    const result: ReturnIntelligenceResult = {
      range: { from: data.from, to: data.to },
      kpis: computeKpis(outcomes),
      previousKpis,
      trend: computeTrend(outcomes, data.from, data.to),
      previousTrend,
      provinces: aggregateByLocation(
        outcomes,
        (o) =>
          o.province ? { location: o.province, parentProvince: null } : null,
        data.minMaturedSample,
      ).sort((a, b) => (b.returnRatePct ?? -1) - (a.returnRatePct ?? -1)),
      cities: aggregateByLocation(
        outcomes,
        (o) =>
          o.city && o.source === 'storefront'
            ? { location: o.city, parentProvince: o.province }
            : null,
        data.minMaturedSample,
      ).sort((a, b) => (b.returnRatePct ?? -1) - (a.returnRatePct ?? -1)),
      pendingReturnOrdersList: outcomes
        .filter((o) => o.outcome === 'pendingReturn')
        .map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          customerName: o.customerName,
          source: o.source,
          placedAt: o.placedAt,
          totalCents: o.totalCents,
        }))
        .sort(
          (a, b) =>
            new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime(),
        ),
      dataNotes: RETURN_INTELLIGENCE_DATA_NOTES,
    }
    returnIntelligenceCache.set(cacheKey, result)
    return result
  })

export interface IncomingReturn {
  id: string
  orderId: string
  orderNumber: string
  customerName: string
  source: OrderSource
  reason: string
  requestedAt: string
  /** When our own `returns` row last changed. Not a delivery promise — a
   *  sync timestamp, surfaced as such in the UI. */
  lastSyncedAt: string
  refundAmountCents: number
  /** The buyer's return parcel waybill and courier (TikTok Shop gives one
   *  once the buyer ships it; see migration 0162). */
  returnTrackingNumber: string | null
  returnCarrier: string | null
}

// Deliberately NOT scoped by the page's date-range picker — this is a
// live "what's in transit right now" snapshot, not a historical report.
// A return can be requested long after its order was placed, so filtering
// by the order's placed_at (like fetchOrderOutcomes does) would wrongly
// exclude an old order's return that only shipped back today.
export const getIncomingReturns = createServerFn({ method: 'GET' }).handler(
  async (): Promise<IncomingReturn[]> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const returns = await fetchAllRows((offset) =>
      admin
        .from('returns')
        .select(
          'id, order_id, reason, requested_at, updated_at, refund_amount_cents, return_tracking_number, return_carrier',
        )
        .eq('status', 'approved')
        .order('updated_at', { ascending: false })
        .range(offset, offset + 999),
    )
    if (returns.length === 0) return []

    // returns.order_id -> orders isn't a declared Relationships entry in
    // database.types.ts (same reason computeCancelledAndReturns above does
    // a separate lookup instead of an embedded select) — so this is a
    // second query rather than a join.
    const orderIds = Array.from(new Set(returns.map((r) => r.order_id)))
    const orders = await fetchAllRows((offset) =>
      admin
        .from('orders')
        .select(
          'id, order_number, source, customer:customers(full_name, email)',
        )
        .in('id', orderIds)
        .range(offset, offset + 999),
    )
    const orderById = new Map(orders.map((o) => [o.id, o]))

    return returns.flatMap((r) => {
      const order = orderById.get(r.order_id)
      if (!order) return []
      return [
        {
          id: r.id,
          orderId: r.order_id,
          orderNumber: order.order_number,
          customerName: order.customer.full_name ?? order.customer.email,
          source: order.source,
          reason: r.reason,
          requestedAt: r.requested_at,
          lastSyncedAt: r.updated_at,
          refundAmountCents: r.refund_amount_cents ?? 0,
          returnTrackingNumber: r.return_tracking_number,
          returnCarrier: r.return_carrier,
        },
      ]
    })
  },
)

export const getSalesByChannel = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
      brand: z.string().optional(),
      comparePrevious: z.boolean().default(false),
      tz: z.enum(['ph', 'la']).default('ph'),
    }),
  )
  .handler(async ({ data }): Promise<SalesByChannelResult> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const current = await computeChannelSales(
      admin,
      data.from,
      data.to,
      data.channel,
      data.brand,
      data.tz,
    )

    let previous: SalesByChannelResult['previous'] = null
    if (data.comparePrevious) {
      const prev = previousPeriod(data.from, data.to)
      const prevResult = await computeChannelSales(
        admin,
        prev.from,
        prev.to,
        data.channel,
        data.brand,
        data.tz,
      )
      previous = {
        channels: prevResult.channels,
        totals: prevResult.totals,
        daily: prevResult.daily,
      }
    }

    return {
      range: { from: data.from, to: data.to },
      channels: current.channels,
      totals: current.totals,
      daily: current.daily,
      previous,
    }
  })

export interface CustomerTypeBucket {
  salesCents: number
  orderCount: number
  customerCount: number
}

export interface SalesByCustomerTypeResult {
  firstTime: CustomerTypeBucket
  repeat: CustomerTypeBucket
  /** (repeat customers ÷ all customers who ordered in this range) × 100 —
   *  null once no one ordered in the range at all. Reuses the exact same
   *  new/existing classification as firstTime/repeat above, so this number
   *  and the donut it sits next to are always consistent with each other. */
  retentionRatePct: number | null
}

/**
 * Splits this range's sales between customers who are ordering for the
 * very first time ever during it, and customers who already had at least
 * one order before the range started — classified per CUSTOMER, not per
 * order, so a returning customer's second order this period still counts
 * as "repeat" sales, and a brand-new customer's second order this same
 * period still counts as "first-time" sales (they were still acquired
 * during this window either way).
 */
export const getSalesByCustomerType = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
      brand: z.string().optional(),
    }),
  )
  .handler(async ({ data }): Promise<SalesByCustomerTypeResult> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(
      data.from,
      data.to,
    )

    const orders = await fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select('customer_id, status, total_cents')
        .gte('placed_at', rangeStart)
        .lte('placed_at', rangeEnd)
        .range(offset, offset + 999)
      if (data.channel) query = query.eq('source', data.channel)
      if (data.brand) query = query.eq('brand', data.brand)
      return query
    })
    const liveOrders = orders.filter((o) => !VOID_STATUSES.has(o.status))
    const customerIds = Array.from(
      new Set(liveOrders.map((o) => o.customer_id)),
    )

    // Which of these customers already had a real order before this range
    // started — chunked to avoid a large .in() filter (see
    // resolveCollectionScopedProductIds's own comment on the same limit).
    const existingCustomerIds = new Set<string>()
    for (const idsChunk of chunkArray(customerIds, ORDER_ID_CHUNK_SIZE)) {
      const priorOrders = await fetchAllRows((offset) =>
        admin
          .from('orders')
          .select('customer_id, status')
          .in('customer_id', idsChunk)
          .lt('placed_at', rangeStart)
          .range(offset, offset + 999),
      )
      for (const order of priorOrders) {
        if (!VOID_STATUSES.has(order.status)) {
          existingCustomerIds.add(order.customer_id)
        }
      }
    }

    let firstTimeSalesCents = 0
    let firstTimeOrderCount = 0
    let repeatSalesCents = 0
    let repeatOrderCount = 0
    const firstTimeCustomers = new Set<string>()
    const repeatCustomers = new Set<string>()

    for (const order of liveOrders) {
      if (existingCustomerIds.has(order.customer_id)) {
        repeatSalesCents += order.total_cents
        repeatOrderCount += 1
        repeatCustomers.add(order.customer_id)
      } else {
        firstTimeSalesCents += order.total_cents
        firstTimeOrderCount += 1
        firstTimeCustomers.add(order.customer_id)
      }
    }

    const totalCustomers = firstTimeCustomers.size + repeatCustomers.size

    return {
      firstTime: {
        salesCents: firstTimeSalesCents,
        orderCount: firstTimeOrderCount,
        customerCount: firstTimeCustomers.size,
      },
      repeat: {
        salesCents: repeatSalesCents,
        orderCount: repeatOrderCount,
        customerCount: repeatCustomers.size,
      },
      retentionRatePct:
        totalCustomers > 0
          ? (repeatCustomers.size / totalCustomers) * 100
          : null,
    }
  })

export interface SalesAnalyticsTotals {
  grossSalesCents: number
  discountsCents: number
  refundsCents: number
  netSalesCents: number
  orderCount: number
  aovCents: number
  cancelledOrderCount: number
  cancelledAmountCents: number
  failedDeliveryCount: number
  failedDeliveryAmountCents: number
}

export interface SalesAnalyticsDailyPoint {
  date: string
  grossSalesCents: number
  netSalesCents: number
  orderCount: number
  aovCents: number
}

/**
 * Gross sales here is grossSalesCentsForOrder (channel-aware: shipping only
 * counts for Online Store, never for a marketplace — see that function's
 * doc comment), so Discounts can be broken out as its own line matching what
 * a Sales Analytics breakdown is expected to show. netSalesCents =
 * grossSalesCents - discounts - refunds; unlike total_cents this excludes a
 * marketplace's shipping fee entirely, since that was never our sale.
 */
async function computeSalesAnalytics(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  from: string,
  to: string,
  channelFilter: OrderSource | undefined,
  brandFilter: string | undefined,
): Promise<{
  totals: SalesAnalyticsTotals
  daily: SalesAnalyticsDailyPoint[]
}> {
  const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(from, to)

  // Cancellations are counted by when they were cancelled, not when the
  // order was originally placed (same distinction getCancelledAndReturns
  // makes) — an order placed weeks ago and cancelled today belongs in
  // today's cancellation count, not the day it was placed. That means this
  // needs its own range query rather than reusing the placed_at-filtered
  // `orders` fetched below. It doesn't depend on `orders` at all, so both
  // run concurrently instead of one after the other.
  const [orders, cancelledOrders] = await Promise.all([
    fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select(
          'id, source, status, placed_at, subtotal_cents, discount_cents, shipping_cents, total_cents',
        )
        .gte('placed_at', rangeStart)
        .lte('placed_at', rangeEnd)
        .range(offset, offset + 999)
      if (channelFilter) query = query.eq('source', channelFilter)
      if (brandFilter) query = query.eq('brand', brandFilter)
      return query
    }),
    fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select('id, source, cancellation_reason, total_cents')
        .eq('status', 'cancelled')
        .gte('cancelled_at', rangeStart)
        .lte('cancelled_at', rangeEnd)
        .range(offset, offset + 999)
      if (channelFilter) query = query.eq('source', channelFilter)
      if (brandFilter) query = query.eq('brand', brandFilter)
      return query
    }),
  ])

  const liveOrders = orders.filter((o) => !VOID_STATUSES.has(o.status))
  const orderIds = liveOrders.map((o) => o.id)

  const refundChunks = await Promise.all(
    chunkArray(orderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
      fetchAllRows((offset) =>
        admin
          .from('order_financial_refunds')
          .select('order_id, refund_amount_cents')
          .eq('status', 'refunded')
          .in('order_id', ids)
          .range(offset, offset + 999),
      ),
    ),
  )
  const refundByOrderId = new Map<string, number>()
  for (const ret of refundChunks.flat()) {
    const current = refundByOrderId.get(ret.order_id) ?? 0
    refundByOrderId.set(ret.order_id, current + (ret.refund_amount_cents ?? 0))
  }

  const cancelledOrderCount = cancelledOrders.length
  // What the order would have been worth had it gone through — the
  // customer-facing total, not gross-sales-minus-COGS, since this is meant
  // to answer "how much sales did we lose to cancellations."
  const cancelledAmountCents = cancelledOrders.reduce(
    (sum, o) => sum + o.total_cents,
    0,
  )
  const failedDeliveryOrders = cancelledOrders.filter(
    (o) =>
      o.source === 'storefront' && o.cancellation_reason === 'failed_delivery',
  )
  const failedDeliveryCount = failedDeliveryOrders.length
  const failedDeliveryAmountCents = failedDeliveryOrders.reduce(
    (sum, o) => sum + o.total_cents,
    0,
  )

  let grossSalesCents = 0
  let discountsCents = 0
  let refundsCents = 0
  for (const order of liveOrders) {
    grossSalesCents += grossSalesCentsForOrder(order)
    discountsCents += order.discount_cents
    refundsCents += refundByOrderId.get(order.id) ?? 0
  }
  const netSalesCents = grossSalesCents - discountsCents - refundsCents
  const orderCount = liveOrders.length
  const aovCents = orderCount > 0 ? Math.round(netSalesCents / orderCount) : 0

  const dailyMap = new Map<
    string,
    { grossSalesCents: number; netSalesCents: number; orderCount: number }
  >()
  for (
    const d = new Date(`${from}T00:00:00Z`);
    d <= new Date(`${to}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    dailyMap.set(d.toISOString().slice(0, 10), {
      grossSalesCents: 0,
      netSalesCents: 0,
      orderCount: 0,
    })
  }
  for (const order of liveOrders) {
    const key = storeLocalDateKey(order.placed_at)
    const bucket = dailyMap.get(key)
    if (!bucket) continue
    const grossCents = grossSalesCentsForOrder(order)
    bucket.grossSalesCents += grossCents
    bucket.netSalesCents +=
      grossCents - order.discount_cents - (refundByOrderId.get(order.id) ?? 0)
    bucket.orderCount += 1
  }
  const daily: SalesAnalyticsDailyPoint[] = Array.from(dailyMap.entries()).map(
    ([date, b]) => ({
      date,
      grossSalesCents: b.grossSalesCents,
      netSalesCents: b.netSalesCents,
      orderCount: b.orderCount,
      aovCents:
        b.orderCount > 0 ? Math.round(b.netSalesCents / b.orderCount) : 0,
    }),
  )

  return {
    totals: {
      grossSalesCents,
      discountsCents,
      refundsCents,
      netSalesCents,
      orderCount,
      aovCents,
      cancelledOrderCount,
      cancelledAmountCents,
      failedDeliveryCount,
      failedDeliveryAmountCents,
    },
    daily,
  }
}

export interface SalesAnalyticsResult {
  range: { from: string; to: string }
  totals: SalesAnalyticsTotals
  previousTotals: SalesAnalyticsTotals | null
  daily: Array<
    SalesAnalyticsDailyPoint & {
      previousGrossSalesCents: number
      previousNetSalesCents: number
      previousAovCents: number
    }
  >
}

const salesAnalyticsCache = createTtlCache<SalesAnalyticsResult>(
  ANALYTICS_CACHE_TTL_MS,
)

export const getSalesAnalytics = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
      brand: z.string().optional(),
      comparePrevious: z.boolean().default(false),
    }),
  )
  .handler(async ({ data }): Promise<SalesAnalyticsResult> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}|${data.channel ?? 'all'}|${data.brand ?? 'all'}|${data.comparePrevious}`
    const cached = salesAnalyticsCache.get(cacheKey)
    if (cached) return cached

    const admin = getSupabaseAdminClient()

    // The previous-period comparison is completely independent of the
    // current period's data, so both run concurrently instead of one after
    // the other when comparePrevious is on — halving the wall-clock time
    // for that case.
    const [current, prevResult] = await Promise.all([
      computeSalesAnalytics(
        admin,
        data.from,
        data.to,
        data.channel,
        data.brand,
      ),
      data.comparePrevious
        ? (() => {
            const prev = previousPeriod(data.from, data.to)
            return computeSalesAnalytics(
              admin,
              prev.from,
              prev.to,
              data.channel,
              data.brand,
            )
          })()
        : null,
    ])

    const previousTotals: SalesAnalyticsTotals | null =
      prevResult?.totals ?? null
    const previousDaily: SalesAnalyticsDailyPoint[] = prevResult?.daily ?? []

    const daily = current.daily.map((point, i) => ({
      ...point,
      previousGrossSalesCents: previousDaily[i]?.grossSalesCents ?? 0,
      previousNetSalesCents: previousDaily[i]?.netSalesCents ?? 0,
      previousAovCents: previousDaily[i]?.aovCents ?? 0,
    }))

    const result: SalesAnalyticsResult = {
      range: { from: data.from, to: data.to },
      totals: current.totals,
      previousTotals,
      daily,
    }
    salesAnalyticsCache.set(cacheKey, result)
    return result
  })

export interface FacebookAdsSalesTotals {
  grossSalesCents: number
  orderCount: number
  aovCents: number
  /** This period's Facebook-ad-attributed gross sales as a share of all
   *  storefront gross sales (same range/brand filter) — null when there
   *  were no storefront sales at all in range, not when it's legitimately
   *  0%. */
  percentOfStorefrontGrossSales: number | null
}

export interface FacebookAdsSalesDailyPoint {
  date: string
  grossSalesCents: number
  previousGrossSalesCents: number
  orderCount: number
}

export interface FacebookAdsSalesResult {
  range: { from: string; to: string }
  totals: FacebookAdsSalesTotals
  previousTotals: FacebookAdsSalesTotals | null
  daily: FacebookAdsSalesDailyPoint[]
}

/**
 * First-click Facebook ad attribution (fbclid captured on landing, see
 * lib/analytics/fbclid.ts) — always scoped to source='storefront' since
 * fbclid can only ever reach place-order.ts through our own checkout; a
 * TikTok/Shopee/Lazada order never carries one. Reports gross sales only
 * (no discounts/refunds netting, unlike computeSalesAnalytics above) — this
 * is meant as a quick "is ad spend working" signal, not a financial
 * reconciliation; the main Sales Analytics cards above already cover that.
 */
async function computeFacebookAdsSales(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  from: string,
  to: string,
  brandFilter: string | undefined,
  tz: ReportTimezone,
): Promise<{
  totals: FacebookAdsSalesTotals
  daily: Array<{ date: string; grossSalesCents: number; orderCount: number }>
}> {
  const { start: rangeStart, end: rangeEnd } = reportRangeToUtcBounds(
    from,
    to,
    tz,
  )

  const [fbOrders, storefrontOrders] = await Promise.all([
    fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select('id, status, placed_at, subtotal_cents, shipping_cents')
        .eq('source', 'storefront')
        .not('fbclid', 'is', null)
        .gte('placed_at', rangeStart)
        .lte('placed_at', rangeEnd)
        .range(offset, offset + 999)
      if (brandFilter) query = query.eq('brand', brandFilter)
      return query
    }),
    fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select('id, status, subtotal_cents, shipping_cents')
        .eq('source', 'storefront')
        .gte('placed_at', rangeStart)
        .lte('placed_at', rangeEnd)
        .range(offset, offset + 999)
      if (brandFilter) query = query.eq('brand', brandFilter)
      return query
    }),
  ])

  const liveFbOrders = fbOrders.filter((o) => !VOID_STATUSES.has(o.status))
  const grossSalesCents = liveFbOrders.reduce(
    (sum, o) => sum + grossSalesCentsForOrder({ ...o, source: 'storefront' }),
    0,
  )
  const orderCount = liveFbOrders.length
  const aovCents = orderCount > 0 ? Math.round(grossSalesCents / orderCount) : 0

  const storefrontGrossSalesCents = storefrontOrders
    .filter((o) => !VOID_STATUSES.has(o.status))
    .reduce(
      (sum, o) => sum + grossSalesCentsForOrder({ ...o, source: 'storefront' }),
      0,
    )
  const percentOfStorefrontGrossSales =
    storefrontGrossSalesCents > 0
      ? Math.round((grossSalesCents / storefrontGrossSalesCents) * 1000) / 10
      : null

  const dailyMap = new Map<
    string,
    { grossSalesCents: number; orderCount: number }
  >()
  for (
    const d = new Date(`${from}T00:00:00Z`);
    d <= new Date(`${to}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    dailyMap.set(d.toISOString().slice(0, 10), {
      grossSalesCents: 0,
      orderCount: 0,
    })
  }
  for (const order of liveFbOrders) {
    const key = reportLocalDateKey(order.placed_at, tz)
    const bucket = dailyMap.get(key)
    if (!bucket) continue
    bucket.grossSalesCents += grossSalesCentsForOrder({
      ...order,
      source: 'storefront',
    })
    bucket.orderCount += 1
  }

  return {
    totals: {
      grossSalesCents,
      orderCount,
      aovCents,
      percentOfStorefrontGrossSales,
    },
    daily: Array.from(dailyMap.entries()).map(([date, b]) => ({
      date,
      ...b,
    })),
  }
}

const facebookAdsSalesCache = createTtlCache<FacebookAdsSalesResult>(
  ANALYTICS_CACHE_TTL_MS,
)

export const getFacebookAdsSales = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      brand: z.string().optional(),
      comparePrevious: z.boolean().default(false),
      tz: z.enum(['ph', 'la']).default('ph'),
    }),
  )
  .handler(async ({ data }): Promise<FacebookAdsSalesResult> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}|${data.brand ?? 'all'}|${data.comparePrevious}|${data.tz}`
    const cached = facebookAdsSalesCache.get(cacheKey)
    if (cached) return cached

    const admin = getSupabaseAdminClient()

    const [current, prevResult] = await Promise.all([
      computeFacebookAdsSales(admin, data.from, data.to, data.brand, data.tz),
      data.comparePrevious
        ? (() => {
            const prev = previousPeriod(data.from, data.to)
            return computeFacebookAdsSales(
              admin,
              prev.from,
              prev.to,
              data.brand,
              data.tz,
            )
          })()
        : null,
    ])

    const previousDaily = prevResult?.daily ?? []
    const daily: FacebookAdsSalesDailyPoint[] = current.daily.map(
      (point, i) => ({
        ...point,
        previousGrossSalesCents: previousDaily[i]?.grossSalesCents ?? 0,
      }),
    )

    const result: FacebookAdsSalesResult = {
      range: { from: data.from, to: data.to },
      totals: current.totals,
      previousTotals: prevResult?.totals ?? null,
      daily,
    }
    facebookAdsSalesCache.set(cacheKey, result)
    return result
  })

/** One mapped product's slice of a campaign. */
export interface CampaignProductPerformance {
  productId: string
  productName: string
  productImage: string | null
  /** This product's share of the campaign's spend: the campaign's total
   *  spend divided evenly across every product mapped to it. */
  adsSpendCents: number
  grossSalesCents: number
  orderCount: number
  /** Null when ad spend was 0 in range — not a real 0x, undefined (nothing
   *  to divide by). Same convention as AdsEfficiencyTotals.roas. */
  roas: number | null
  costPerPurchaseCents: number | null
}

/** One Meta campaign, with totals across every product mapped to it. */
export interface CampaignPerformanceRow {
  campaignName: string
  /** The campaign's full spend in range. */
  adsSpendCents: number
  /** Sum of every mapped product's gross sales. */
  grossSalesCents: number
  /** Distinct orders containing any mapped product — an order with two of
   *  the campaign's products counts once. */
  orderCount: number
  roas: number | null
  costPerPurchaseCents: number | null
  /** Meta's current effective status for this campaign ('ACTIVE',
   *  'PAUSED', 'ARCHIVED', ...) — null when Windsor reported no rows for it
   *  in this range (e.g. it had no delivery at all in the window). */
  effectiveStatus: string | null
  /** Per-product breakdown, highest gross sales first. */
  products: CampaignProductPerformance[]
}

export interface CampaignAdsPerformanceResult {
  range: { from: string; to: string }
  campaigns: CampaignPerformanceRow[]
}

/**
 * Gross sales/order counts for each mapped campaign's *product*, across
 * that product's orders in range on every channel (storefront, TikTok
 * Shop, Shopee, Lazada — matching how the rest of this page's totals
 * blend every channel), not just orders this specific campaign actually
 * drove. There's no click-level ad attribution here — this is a product-
 * level proxy ("how is the product this campaign advertises actually
 * selling"), so it also counts that product's organic/other-channel
 * demand, not just traffic from this campaign.
 */
interface ProductSales {
  grossSalesCents: number
  /** Distinct orders containing this product — kept as ids (not a count)
   *  so a multi-product campaign can count an order once across products. */
  orderIds: Set<string>
}

async function computeProductSalesByProductId(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  productIds: string[],
  from: string,
  to: string,
  brandFilter: string | undefined,
  tz: ReportTimezone,
): Promise<Map<string, ProductSales>> {
  const result = new Map<string, ProductSales>()
  if (productIds.length === 0) return result

  const { start: rangeStart, end: rangeEnd } = reportRangeToUtcBounds(
    from,
    to,
    tz,
  )

  const variants = await fetchAllRows((offset) =>
    admin
      .from('product_variants')
      .select('id, product_id')
      .in('product_id', productIds)
      .range(offset, offset + 999),
  )
  if (variants.length === 0) return result
  const productIdByVariantId = new Map(
    variants.map((v) => [v.id, v.product_id]),
  )

  const items = await fetchAllRows((offset) => {
    let query = admin
      .from('order_items')
      .select(
        'order_id, variant_id, line_total_cents, order:orders!inner(status, brand, placed_at)',
      )
      .in('variant_id', Array.from(productIdByVariantId.keys()))
      .gte('order.placed_at', rangeStart)
      .lte('order.placed_at', rangeEnd)
      .range(offset, offset + 999)
    if (brandFilter) query = query.eq('order.brand', brandFilter)
    return query
  })

  for (const item of items) {
    if (item.variant_id === null || VOID_STATUSES.has(item.order.status))
      continue
    const productId = productIdByVariantId.get(item.variant_id)
    if (!productId) continue

    const bucket = result.get(productId) ?? {
      grossSalesCents: 0,
      orderIds: new Set<string>(),
    }
    bucket.grossSalesCents += item.line_total_cents
    bucket.orderIds.add(item.order_id)
    result.set(productId, bucket)
  }
  return result
}

const campaignAdsPerformanceCache =
  createTtlCache<CampaignAdsPerformanceResult>(ANALYTICS_CACHE_TTL_MS)

/**
 * Per-campaign ROAS/cost-per-purchase for the admin Ads Efficiency page.
 * One row per mapped campaign, with a per-product breakdown — only
 * campaigns staff have explicitly mapped (see
 * server/admin/campaign-mapping.ts) — an unmapped campaign has no product
 * to show, and campaign naming isn't reliable enough to auto-match. Ad
 * spend comes from Windsor's per-campaign breakdown for this exact date
 * range (so it moves with the page's own date picker/tz toggle, unlike the
 * campaign *list* in campaign-mapping.ts, which always looks at a fixed
 * trailing 90 days so a campaign a staffer hasn't mapped yet doesn't
 * disappear just because the Ads Efficiency range is narrower).
 */
export const getCampaignAdsPerformance = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      brand: z.string().optional(),
      tz: z.enum(['ph', 'la']).default('ph'),
    }),
  )
  .handler(async ({ data }): Promise<CampaignAdsPerformanceResult> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}|${data.brand ?? 'all'}|${data.tz}`
    const cached = campaignAdsPerformanceCache.get(cacheKey)
    if (cached) return cached

    const admin = getSupabaseAdminClient()

    const mappingRows = await admin
      .from('meta_campaign_product_mappings')
      .select('campaign_name, product_id, product:products(name, images)')
      .then(({ data: rows, error }) => {
        if (error) throw error
        return rows
      })
    const productIds = Array.from(
      new Set(mappingRows.map((row) => row.product_id)),
    )

    const [salesByProduct, spendByCampaign] = await Promise.all([
      computeProductSalesByProductId(
        admin,
        productIds,
        data.from,
        data.to,
        data.brand,
        data.tz,
      ),
      getMetaCampaignSpendCents({ from: data.from, to: data.to }),
    ])

    const productsByCampaign = new Map<string, typeof mappingRows>()
    for (const row of mappingRows) {
      const list = productsByCampaign.get(row.campaign_name) ?? []
      list.push(row)
      productsByCampaign.set(row.campaign_name, list)
    }

    // A campaign mapped to several products splits its spend evenly
    // across them for the per-product breakdown; the campaign row itself
    // carries the full spend against the combined sales.
    const campaigns: CampaignPerformanceRow[] = Array.from(
      productsByCampaign,
      ([campaignName, rows]): CampaignPerformanceRow => {
        const campaignSpend = spendByCampaign.get(campaignName)
        const adsSpendCents = campaignSpend?.spendCents ?? 0
        const productSpendCents = Math.round(adsSpendCents / rows.length)
        const campaignOrderIds = new Set<string>()

        const products = rows
          .map((row): CampaignProductPerformance => {
            const sales = salesByProduct.get(row.product_id)
            const grossSalesCents = sales?.grossSalesCents ?? 0
            const orderCount = sales?.orderIds.size ?? 0
            sales?.orderIds.forEach((id) => campaignOrderIds.add(id))
            return {
              productId: row.product_id,
              productName: row.product.name,
              productImage: row.product.images[0] ?? null,
              adsSpendCents: productSpendCents,
              grossSalesCents,
              orderCount,
              roas:
                productSpendCents > 0
                  ? grossSalesCents / productSpendCents
                  : null,
              costPerPurchaseCents:
                orderCount > 0
                  ? Math.round(productSpendCents / orderCount)
                  : null,
            }
          })
          .sort((a, b) => b.grossSalesCents - a.grossSalesCents)

        const grossSalesCents = products.reduce(
          (sum, product) => sum + product.grossSalesCents,
          0,
        )
        const orderCount = campaignOrderIds.size
        return {
          campaignName,
          adsSpendCents,
          grossSalesCents,
          orderCount,
          roas: adsSpendCents > 0 ? grossSalesCents / adsSpendCents : null,
          costPerPurchaseCents:
            orderCount > 0 ? Math.round(adsSpendCents / orderCount) : null,
          effectiveStatus: campaignSpend?.effectiveStatus ?? null,
          products,
        }
      },
    ).sort((a, b) => b.adsSpendCents - a.adsSpendCents)

    const result: CampaignAdsPerformanceResult = {
      range: { from: data.from, to: data.to },
      campaigns,
    }
    campaignAdsPerformanceCache.set(cacheKey, result)
    return result
  })

export interface ProductProfitRow {
  productId: string | null
  productName: string
  imageUrl: string | null
  unitsSold: number
  grossSalesCents: number
  /** This product's share of marketplace platform fees across every order
   *  it appeared in. Shopee/TikTok charge fees per order, not per line item,
   *  so an order's platform_fees_cents is split across its items by each
   *  item's share of that order's line_total_cents — a product bought
   *  alongside expensive items in one order absorbs proportionally more of
   *  that order's fee than one bought alongside cheap items. */
  platformFeesCents: number
  netProfitCents: number
  marginPct: number | null
  srpCents: number | null
  costCents: number | null
  netProfitPerUnitCents: number | null
  /** Live stock on hand, summed across all of the product's variants —
   *  independent of the row's date range. Null for snapshot-name buckets
   *  (line items with no variant, e.g. a manual price adjustment). */
  currentStockOnHand: number | null
  /** Distinct orders that included this product within the selected range
   *  — not unitsSold, which counts quantity (a single 3-unit order counts
   *  once here, three times there). */
  orderCount: number
  /** orderCount ÷ the number of calendar days in [from, to] (inclusive) —
   *  scoped to whatever date range is currently selected, unlike the
   *  Restock table's fixed 30-day velocity window below. */
  avgOrdersPerDay: number
}

const productProfitCache = createTtlCache<ProductProfitRow[]>(
  ANALYTICS_CACHE_TTL_MS,
)

interface CollectionProductInfo {
  productName: string
  imageUrl: string | null
  currentStockOnHand: number
  srpCents: number | null
  costCents: number | null
}

/**
 * Every product currently belonging to a collection, with the metadata
 * needed to both scope getProductProfitBreakdown's sales query AND
 * synthesize a zero-sales row for a product that's in the collection but
 * didn't sell in the selected range (see getProductProfitBreakdown's own
 * "every collection product should appear" backfill below) — for the
 * Product Analytics page's "By Collection" tab. Deliberately NOT the
 * storefront's own listActiveProducts/fetchCollectionListingScope path
 * (queries.ts): that one restricts to status='active' since it's building a
 * live shelf, but analytics needs to include a product that sold during the
 * selected range and has since been archived. Mirrors the same manual-pin-
 * plus-auto-match-rules logic otherwise (product_collections union
 * matchesRules) so a collection's analytics agree with what customers
 * actually saw.
 */
async function resolveCollectionProducts(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  collectionId: string,
): Promise<Map<string, CollectionProductInfo>> {
  const { data: collection, error: collectionError } = await admin
    .from('collections')
    .select('brand, match_type, rules')
    .eq('id', collectionId)
    .maybeSingle()
  if (collectionError) throw collectionError
  if (!collection) return new Map()

  const [{ data: memberships, error: membershipError }, products] =
    await Promise.all([
      admin
        .from('product_collections')
        .select('product_id')
        .eq('collection_id', collectionId),
      fetchAllRows((offset) =>
        admin
          .from('products')
          .select(
            'id, name, images, product_type, status, tags, variants:product_variants(price_cents, cost_cents, is_pre_order, pre_order_available, inventory(quantity_available, quantity_on_hand))',
          )
          .eq('brand', collection.brand)
          .range(offset, offset + 999),
      ),
    ])
  if (membershipError) throw membershipError

  function productInfo(p: (typeof products)[number]): CollectionProductInfo {
    let stockOnHand = 0
    let costSum = 0
    let costCount = 0
    let srpSum = 0
    for (const v of p.variants) {
      for (const inv of v.inventory) stockOnHand += inv.quantity_on_hand
      if (v.cost_cents !== null) {
        costSum += v.cost_cents
        costCount += 1
      }
      srpSum += v.price_cents
    }
    return {
      productName: p.name,
      imageUrl: p.images[0] ?? null,
      currentStockOnHand: stockOnHand,
      costCents: costCount > 0 ? Math.round(costSum / costCount) : null,
      srpCents:
        p.variants.length > 0 ? Math.round(srpSum / p.variants.length) : null,
    }
  }

  const rules = collectionRuleSchema.array().parse(collection.rules ?? [])
  const productById = new Map(products.map((p) => [p.id, p]))
  const result = new Map<string, CollectionProductInfo>()
  for (const m of memberships) {
    const p = productById.get(m.product_id)
    if (p) result.set(p.id, productInfo(p))
  }
  for (const p of products) {
    if (result.has(p.id)) continue
    const inventoryStock = p.variants.reduce(
      (sum, v) =>
        sum +
        v.inventory.reduce((s, inv) => s + inv.quantity_available, 0) +
        (v.is_pre_order ? v.pre_order_available : 0),
      0,
    )
    const lowestPriceCents = p.variants.reduce<number | null>(
      (min, v) => (min === null || v.price_cents < min ? v.price_cents : min),
      null,
    )
    const matches = matchesRules(
      {
        name: p.name,
        productType: p.product_type,
        status: p.status,
        tags: p.tags,
        inventoryStock,
        lowestPriceCents,
      },
      rules,
      collection.match_type,
    )
    if (matches) result.set(p.id, productInfo(p))
  }
  return result
}

export const getProductProfitBreakdown = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
      brand: z.string().optional(),
      tz: z.enum(['ph', 'la']).default('ph'),
      collectionId: z.string().uuid().optional(),
    }),
  )
  .handler(async ({ data }): Promise<ProductProfitRow[]> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}|${data.channel ?? 'all'}|${data.brand ?? 'all'}|${data.tz}|${data.collectionId ?? 'all'}`
    const cached = productProfitCache.get(cacheKey)
    if (cached) return cached

    const admin = getSupabaseAdminClient()

    const collectionProducts = data.collectionId
      ? await resolveCollectionProducts(admin, data.collectionId)
      : null
    const collectionProductIds = collectionProducts
      ? new Set(collectionProducts.keys())
      : null

    const { start: rangeStart, end: rangeEnd } = reportRangeToUtcBounds(
      data.from,
      data.to,
      data.tz,
    )

    const orders = await fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select('id, status, platform_fees_cents')
        .gte('placed_at', rangeStart)
        .lte('placed_at', rangeEnd)
        .range(offset, offset + 999)
      if (data.channel) query = query.eq('source', data.channel)
      if (data.brand) query = query.eq('brand', data.brand)
      return query
    })
    const liveOrders = orders.filter((o) => !VOID_STATUSES.has(o.status))
    const liveOrderIds = liveOrders.map((o) => o.id)
    if (liveOrderIds.length === 0) {
      productProfitCache.set(cacheKey, [])
      return []
    }
    const platformFeesByOrderId = new Map(
      liveOrders.map((o) => [o.id, o.platform_fees_cents]),
    )

    const itemChunks = await Promise.all(
      chunkArray(liveOrderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('order_items')
            .select(
              'order_id, variant_id, product_name_snapshot, quantity, line_total_cents',
            )
            .in('order_id', ids)
            .range(offset, offset + 999),
        ),
      ),
    )
    const items = itemChunks.flat()

    // An order's platform fee is split across its own items by each item's
    // share of that order's total line_total_cents — computed once per
    // order up front so every item lookup below is just a division, not a
    // re-scan of the order's other items.
    const orderLineTotalById = new Map<string, number>()
    for (const item of items) {
      orderLineTotalById.set(
        item.order_id,
        (orderLineTotalById.get(item.order_id) ?? 0) + item.line_total_cents,
      )
    }
    function platformFeeShareForItem(item: (typeof items)[number]): number {
      const orderFeeCents = platformFeesByOrderId.get(item.order_id) ?? 0
      if (orderFeeCents === 0) return 0
      const orderLineTotal = orderLineTotalById.get(item.order_id) ?? 0
      if (orderLineTotal <= 0) return 0
      return orderFeeCents * (item.line_total_cents / orderLineTotal)
    }

    const variantIds = Array.from(
      new Set(
        items.map((i) => i.variant_id).filter((v): v is string => v !== null),
      ),
    )
    const variantChunks = await Promise.all(
      chunkArray(variantIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('product_variants')
            .select('id, product_id, price_cents, cost_cents')
            .in('id', ids)
            .range(offset, offset + 999),
        ),
      ),
    )
    const variants = variantChunks.flat()
    const variantById = new Map(variants.map((v) => [v.id, v]))

    // order_items.variant_id is nullable (ON DELETE SET NULL — see
    // 0001_init_schema.sql:412): once a variant is deleted/replaced (e.g. a
    // size re-added during a product edit), every historical order_items row
    // that used it loses its variant_id, leaving only product_name_snapshot
    // (the product's name captured at order time) to identify it. Resolve
    // those back to the live product by name so they land in the same bucket
    // as the product's other, intact sales instead of splitting into a
    // separate "orphaned" row with no cost data. Best-effort: if two
    // different products ever shared the exact same name, this picks
    // whichever one the query happens to return first.
    const orphanNames = Array.from(
      new Set(
        items
          .filter((i) => i.variant_id === null)
          .map((i) => i.product_name_snapshot),
      ),
    )
    const productIdByOrphanName = new Map<string, string>()
    if (orphanNames.length > 0) {
      const orphanMatches = await fetchAllRows((offset) =>
        admin
          .from('products')
          .select('id, name')
          .in('name', orphanNames)
          .range(offset, offset + 999),
      )
      for (const p of orphanMatches) {
        if (!productIdByOrphanName.has(p.name)) {
          productIdByOrphanName.set(p.name, p.id)
        }
      }
    }

    const productIds = Array.from(
      new Set([
        ...variants.map((v) => v.product_id),
        ...productIdByOrphanName.values(),
      ]),
    )
    const productChunks = await Promise.all(
      chunkArray(productIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('products')
            .select('id, name, images')
            .in('id', ids)
            .range(offset, offset + 999),
        ),
      ),
    )
    const products = productChunks.flat()
    const productNameById = new Map(products.map((p) => [p.id, p.name]))
    const productImageById = new Map(
      products.map((p) => [p.id, p.images[0] ?? null]),
    )

    // Current stock is a live figure, not scoped to the date range — fetched
    // across ALL of each product's variants (not just the ones sold in this
    // range), since a size that didn't sell still counts toward stock on hand.
    // Also doubles as the cost/SRP fallback for orphaned line items above —
    // their own variant's price/cost is gone, so the average across the
    // product's currently active variants is the best available estimate,
    // and a real average beats silently treating cost as ₱0 (which used to
    // inflate margin on those units to an artificial 100%).
    const stockRowChunks = await Promise.all(
      chunkArray(productIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('products')
            .select(
              'id, variants:product_variants(price_cents, cost_cents, inventory(quantity_on_hand))',
            )
            .in('id', ids)
            .range(offset, offset + 999),
        ),
      ),
    )
    const stockRows = stockRowChunks.flat()
    const currentStockByProduct = new Map<string, number>()
    const avgCostByProduct = new Map<string, number>()
    const avgSrpByProduct = new Map<string, number>()
    for (const row of stockRows) {
      let stock = 0
      let costSum = 0
      let costCount = 0
      let srpSum = 0
      for (const variant of row.variants) {
        for (const inv of variant.inventory) stock += inv.quantity_on_hand
        // cost_cents is nullable (staff hasn't always filled it in) — only
        // average over variants that actually have one set, rather than
        // treating a missing cost as ₱0 and dragging the average down.
        if (variant.cost_cents !== null) {
          costSum += variant.cost_cents
          costCount += 1
        }
        srpSum += variant.price_cents
      }
      currentStockByProduct.set(row.id, stock)
      if (costCount > 0) {
        avgCostByProduct.set(row.id, Math.round(costSum / costCount))
      }
      if (row.variants.length > 0) {
        avgSrpByProduct.set(row.id, Math.round(srpSum / row.variants.length))
      }
    }

    interface Bucket {
      productId: string | null
      name: string
      imageUrl: string | null
      unitsSold: number
      grossSalesCents: number
      costOfGoodsCents: number
      platformFeesCents: number
      srpCents: number | null
      costCents: number | null
      orderIds: Set<string>
    }
    const buckets = new Map<string, Bucket>()
    for (const item of items) {
      const variant = item.variant_id
        ? variantById.get(item.variant_id)
        : undefined
      // A variant-less item still resolves to its real product via the
      // name lookup above, whenever that product still exists — only a
      // renamed/fully-deleted product falls through to the snapshot-name
      // bucket below.
      const productId =
        variant?.product_id ??
        productIdByOrphanName.get(item.product_name_snapshot) ??
        null
      // A collection-scoped view can only ever attribute a sale to a real,
      // resolvable product — an unresolvable snapshot-name line item has no
      // way to confirm collection membership, so it's excluded rather than
      // guessed into or out of scope.
      if (
        collectionProductIds &&
        (productId === null || !collectionProductIds.has(productId))
      ) {
        continue
      }
      // Line items with no variant AND no resolvable product (e.g. a manual
      // price adjustment, or the product itself was deleted) get grouped by
      // their own snapshot name instead of a shared product.
      const key = productId ?? `snapshot:${item.product_name_snapshot}`
      // Fallback cost/SRP for a variant-less item: the average across the
      // resolved product's currently active variants, not ₱0 — a real
      // estimate instead of silently inflating this unit's margin to 100%.
      const fallbackCostCents = productId
        ? (avgCostByProduct.get(productId) ?? 0)
        : 0
      const fallbackSrpCents = productId
        ? (avgSrpByProduct.get(productId) ?? null)
        : null
      const bucket = buckets.get(key) ?? {
        productId,
        name: productId
          ? (productNameById.get(productId) ?? item.product_name_snapshot)
          : item.product_name_snapshot,
        imageUrl: productId ? (productImageById.get(productId) ?? null) : null,
        unitsSold: 0,
        grossSalesCents: 0,
        costOfGoodsCents: 0,
        platformFeesCents: 0,
        srpCents: variant?.price_cents ?? fallbackSrpCents,
        costCents:
          variant?.cost_cents ?? (productId ? fallbackCostCents : null),
        orderIds: new Set<string>(),
      }
      bucket.unitsSold += item.quantity
      bucket.grossSalesCents += item.line_total_cents
      bucket.costOfGoodsCents +=
        (variant?.cost_cents ?? fallbackCostCents) * item.quantity
      bucket.platformFeesCents += platformFeeShareForItem(item)
      bucket.orderIds.add(item.order_id)
      buckets.set(key, bucket)
    }

    const rangeDayCount = Math.max(
      1,
      Math.round(
        (new Date(`${data.to}T00:00:00Z`).getTime() -
          new Date(`${data.from}T00:00:00Z`).getTime()) /
          86_400_000,
      ) + 1,
    )

    const rows: ProductProfitRow[] = Array.from(buckets.values()).map((b) => {
      const platformFeesCents = Math.round(b.platformFeesCents)
      const netProfitCents =
        b.grossSalesCents - b.costOfGoodsCents - platformFeesCents
      return {
        productId: b.productId,
        productName: b.name,
        imageUrl: b.imageUrl,
        unitsSold: b.unitsSold,
        grossSalesCents: b.grossSalesCents,
        platformFeesCents,
        netProfitCents,
        marginPct:
          b.grossSalesCents > 0
            ? (netProfitCents / b.grossSalesCents) * 100
            : null,
        srpCents: b.srpCents,
        costCents: b.costCents,
        netProfitPerUnitCents:
          b.unitsSold > 0 ? Math.round(netProfitCents / b.unitsSold) : null,
        currentStockOnHand: b.productId
          ? (currentStockByProduct.get(b.productId) ?? 0)
          : null,
        orderCount: b.orderIds.size,
        avgOrdersPerDay: b.orderIds.size / rangeDayCount,
      }
    })

    // A collection-scoped view lists every product currently in the
    // collection, not just the ones that happened to sell in this range —
    // otherwise a slow-moving or brand-new product would look like it
    // doesn't exist instead of "zero sales."
    if (collectionProducts) {
      const soldProductIds = new Set(
        rows.map((r) => r.productId).filter((id): id is string => id !== null),
      )
      for (const [productId, info] of collectionProducts) {
        if (soldProductIds.has(productId)) continue
        rows.push({
          productId,
          productName: info.productName,
          imageUrl: info.imageUrl,
          unitsSold: 0,
          grossSalesCents: 0,
          platformFeesCents: 0,
          netProfitCents: 0,
          marginPct: null,
          srpCents: info.srpCents,
          costCents: info.costCents,
          netProfitPerUnitCents: null,
          currentStockOnHand: info.currentStockOnHand,
          orderCount: 0,
          avgOrdersPerDay: 0,
        })
      }
    }

    const result = rows.sort((a, b) => b.netProfitCents - a.netProfitCents)

    productProfitCache.set(cacheKey, result)
    return result
  })

export interface AbProfitRow {
  productId: string
  productName: string
  imageUrl: string | null
  unitsSold: number
  /** What Spades pays for these units — product_variants.cost_cents × qty,
   *  the same figure the rest of this page calls "Cost of Goods." From
   *  AB's side, this is AB's own revenue on the internal sale. */
  spadesCogsCents: number
  /** What it actually cost AB to manufacture these units —
   *  product_variants.ab_cost_cents × qty. */
  abCostCents: number
  /** spadesCogsCents - abCostCents — AB's own profit on what it charges
   *  Spades, not Spades' retail margin (that's the regular Profit tab). */
  abProfitCents: number
  /** abProfitCents ÷ spadesCogsCents — AB's margin on its internal sale
   *  price to Spades, not on Spades' eventual retail price. */
  abMarginPct: number | null
}

export interface AbProfitSummary {
  unitsSold: number
  spadesCogsCents: number
  abCostCents: number
  abProfitCents: number
  abMarginPct: number | null
  /** Distinct products that had BOTH cost_cents and ab_cost_cents set on
   *  at least one sold variant in range — i.e. products this breakdown
   *  could actually account for. */
  productCount: number
}

export interface AbProfitResult {
  summary: AbProfitSummary
  products: AbProfitRow[]
}

const EMPTY_AB_PROFIT_SUMMARY: AbProfitSummary = {
  unitsSold: 0,
  spadesCogsCents: 0,
  abCostCents: 0,
  abProfitCents: 0,
  abMarginPct: null,
  productCount: 0,
}

const abProfitCache = createTtlCache<AbProfitResult>(ANALYTICS_CACHE_TTL_MS)

/**
 * AB Profit tab — "AB" is the staff's other (sister) manufacturing company.
 * product_variants.cost_cents is what Spades pays AB and books as its own
 * COGS (used everywhere else on this page); ab_cost_cents is what it
 * actually cost AB to make the unit. AB Profit = cost_cents - ab_cost_cents,
 * i.e. AB's own margin on the internal sale — a completely different
 * question from Spades' retail profit (the rest of this page).
 *
 * Deliberately simpler than getProductProfitBreakdown above: no platform-fee
 * splitting (AB's manufacturing margin has nothing to do with which
 * marketplace the unit eventually sold on), no orphaned-variant name
 * resolution or stock-based cost averaging/fallback — a sale whose variant
 * is missing OR has either cost left blank is just excluded from this
 * breakdown entirely (never defaulted to 0, which would misrepresent either
 * a free internal transfer or a 100% AB margin that was never actually set).
 */
export const getAbProfitBreakdown = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
      brand: z.string().optional(),
      tz: z.enum(['ph', 'la']).default('ph'),
    }),
  )
  .handler(async ({ data }): Promise<AbProfitResult> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}|${data.channel ?? 'all'}|${data.brand ?? 'all'}|${data.tz}`
    const cached = abProfitCache.get(cacheKey)
    if (cached) return cached

    const admin = getSupabaseAdminClient()
    const { start: rangeStart, end: rangeEnd } = reportRangeToUtcBounds(
      data.from,
      data.to,
      data.tz,
    )

    const orders = await fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select('id, status')
        .gte('placed_at', rangeStart)
        .lte('placed_at', rangeEnd)
        .range(offset, offset + 999)
      if (data.channel) query = query.eq('source', data.channel)
      if (data.brand) query = query.eq('brand', data.brand)
      return query
    })
    const liveOrderIds = orders
      .filter((o) => !VOID_STATUSES.has(o.status))
      .map((o) => o.id)
    if (liveOrderIds.length === 0) {
      const empty: AbProfitResult = {
        summary: EMPTY_AB_PROFIT_SUMMARY,
        products: [],
      }
      abProfitCache.set(cacheKey, empty)
      return empty
    }

    const itemChunks = await Promise.all(
      chunkArray(liveOrderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('order_items')
            .select('variant_id, quantity')
            .in('order_id', ids)
            .range(offset, offset + 999),
        ),
      ),
    )
    const items = itemChunks
      .flat()
      .filter(
        (i): i is { variant_id: string; quantity: number } =>
          i.variant_id !== null,
      )

    const variantIds = Array.from(new Set(items.map((i) => i.variant_id)))
    const variantChunks = await Promise.all(
      chunkArray(variantIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('product_variants')
            .select('id, product_id, cost_cents, ab_cost_cents')
            .in('id', ids)
            .range(offset, offset + 999),
        ),
      ),
    )
    const variantById = new Map(variantChunks.flat().map((v) => [v.id, v]))

    const productIdsNeeded = Array.from(
      new Set(
        Array.from(variantById.values())
          .filter((v) => v.cost_cents !== null && v.ab_cost_cents !== null)
          .map((v) => v.product_id),
      ),
    )
    if (productIdsNeeded.length === 0) {
      const empty: AbProfitResult = {
        summary: EMPTY_AB_PROFIT_SUMMARY,
        products: [],
      }
      abProfitCache.set(cacheKey, empty)
      return empty
    }
    const productChunks = await Promise.all(
      chunkArray(productIdsNeeded, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('products')
            .select('id, name, images')
            .in('id', ids)
            .range(offset, offset + 999),
        ),
      ),
    )
    const productById = new Map(productChunks.flat().map((p) => [p.id, p]))

    interface Bucket {
      productId: string
      unitsSold: number
      spadesCogsCents: number
      abCostCents: number
    }
    const buckets = new Map<string, Bucket>()
    for (const item of items) {
      const variant = variantById.get(item.variant_id)
      if (
        !variant ||
        variant.cost_cents === null ||
        variant.ab_cost_cents === null
      ) {
        continue
      }
      const bucket = buckets.get(variant.product_id) ?? {
        productId: variant.product_id,
        unitsSold: 0,
        spadesCogsCents: 0,
        abCostCents: 0,
      }
      bucket.unitsSold += item.quantity
      bucket.spadesCogsCents += variant.cost_cents * item.quantity
      bucket.abCostCents += variant.ab_cost_cents * item.quantity
      buckets.set(variant.product_id, bucket)
    }

    const rows: AbProfitRow[] = Array.from(buckets.values())
      .map((b) => {
        const abProfitCents = b.spadesCogsCents - b.abCostCents
        const product = productById.get(b.productId)
        return {
          productId: b.productId,
          productName: product?.name ?? 'Unknown product',
          imageUrl: product?.images[0] ?? null,
          unitsSold: b.unitsSold,
          spadesCogsCents: b.spadesCogsCents,
          abCostCents: b.abCostCents,
          abProfitCents,
          abMarginPct:
            b.spadesCogsCents > 0
              ? (abProfitCents / b.spadesCogsCents) * 100
              : null,
        }
      })
      .sort((a, b) => b.abProfitCents - a.abProfitCents)

    const summary = rows.reduce<AbProfitSummary>(
      (acc, r) => ({
        unitsSold: acc.unitsSold + r.unitsSold,
        spadesCogsCents: acc.spadesCogsCents + r.spadesCogsCents,
        abCostCents: acc.abCostCents + r.abCostCents,
        abProfitCents: acc.abProfitCents + r.abProfitCents,
        abMarginPct: null,
        productCount: acc.productCount + 1,
      }),
      { ...EMPTY_AB_PROFIT_SUMMARY },
    )
    summary.abMarginPct =
      summary.spadesCogsCents > 0
        ? (summary.abProfitCents / summary.spadesCogsCents) * 100
        : null

    const result: AbProfitResult = { summary, products: rows }
    abProfitCache.set(cacheKey, result)
    return result
  })

const VELOCITY_LOOKBACK_DAYS = 30
const VELOCITY_WELL_STOCKED_THRESHOLD = 50
// The only movement types that ever change inventory.quantity_on_hand —
// sale_reserved/sale_released only touch quantity_reserved and would
// corrupt an on-hand reconstruction if included (see restock_variant_stock/
// commit_variant_stock/reserve_variant_stock's own comments in
// 0001_init_schema.sql for which RPC logs which type).
const STOCK_AFFECTING_MOVEMENT_TYPES = [
  'sale_committed',
  'return_in',
  'purchase_in',
  'adjustment',
] as const

export interface ProductVelocitySignal {
  productId: string
  productName: string
  imageUrl: string | null
  currentStockOnHand: number
  /** Plain average over the full trailing 30 days (fixed denominator of
   *  30) — used for cash-cow/clearance classification. */
  avgUnitsPerDay: number
  /** Average over only the days this product's aggregate on-hand stock
   *  was 50+ at the START of that day — a stockout-throttled day (e.g.
   *  one size selling out) undercounts real demand for reasons unrelated
   *  to actual demand, so it's excluded entirely rather than counted as a
   *  low day. Null when there were zero qualifying days — not enough
   *  trustworthy signal to base a restock decision on, so such a product
   *  never appears in the restock table regardless of how low its current
   *  stock is. Used only for the restock table (section 2). */
  avgUnitsPerDayWhenWellStocked: number | null
  qualifyingDayCount: number
}

const productVelocityCache = createTtlCache<ProductVelocitySignal[]>(
  ANALYTICS_CACHE_TTL_MS,
)

/**
 * Per-product 30-day sales velocity plus a reconstructed daily on-hand
 * stock history — powers the Product Analytics page's restock/cash-cow/
 * clearance sections (src/routes/admin/analytics/product-analytics.tsx).
 * There's no per-day stock snapshot table, so each product's stock level
 * at the start of each of the last 30 days is reconstructed by walking
 * inventory_movements backward from the current quantity_on_hand.
 *
 * "Units sold" (order_items.quantity), not distinct order count, is what
 * "orders per day" means throughout — a 3-unit order should weigh the same
 * as three 1-unit orders for stock-planning purposes.
 *
 * Only products with at least a full 30-day history are included (a newer
 * product can't be fairly judged against a 30-day velocity signal) — this
 * function is for restock/cash-cow/clearance decisions only, not the page's
 * separate top-sellers section (which uses getProductProfitBreakdown and
 * has its own interactive date range).
 */
/** Does the actual computation, cached but with no auth check of its own —
 *  callable from any already-authorized server context. Split out from
 *  getProductVelocitySignals so getNewRestockDecisionCount below (and
 *  anything else that needs this signal) can reuse it directly as a plain
 *  function instead of one createServerFn awkwardly invoking another. */
async function computeProductVelocitySignals(
  brand?: (typeof STOREFRONT_BRANDS)[number],
): Promise<ProductVelocitySignal[]> {
  const cacheKey = brand ?? 'all'
  const cached = productVelocityCache.get(cacheKey)
  if (cached) return cached

  const admin = getSupabaseAdminClient()

  const today = daysAgo(0)
  const windowStartDay = daysAgo(VELOCITY_LOOKBACK_DAYS)
  const { start: windowStart, end: windowEnd } = storeRangeToUtcBounds(
    windowStartDay,
    today,
  )

  const products = await fetchAllRows((offset) => {
    let query = admin
      .from('products')
      .select(
        'id, name, images, created_at, variants:product_variants(id, inventory(quantity_on_hand))',
      )
      .eq('status', 'active')
      .lt('created_at', windowStart)
      .range(offset, offset + 999)
    if (brand) query = query.eq('brand', brand)
    return query
  })
  if (products.length === 0) {
    productVelocityCache.set(cacheKey, [])
    return []
  }

  const variantToProduct = new Map<string, string>()
  const currentStockByProduct = new Map<string, number>()
  for (const product of products) {
    let stock = 0
    for (const variant of product.variants) {
      variantToProduct.set(variant.id, product.id)
      for (const inv of variant.inventory) {
        stock += inv.quantity_on_hand
      }
    }
    currentStockByProduct.set(product.id, stock)
  }
  const variantIds = Array.from(variantToProduct.keys())

  // quantity_delta bucketed by (productId, store-local day).
  const deltaByProductAndDay = new Map<string, Map<string, number>>()
  if (variantIds.length > 0) {
    const movementChunks = await Promise.all(
      chunkArray(variantIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('inventory_movements')
            .select('variant_id, quantity_delta, created_at')
            .in('variant_id', ids)
            .in('movement_type', STOCK_AFFECTING_MOVEMENT_TYPES)
            .gte('created_at', windowStart)
            .range(offset, offset + 999),
        ),
      ),
    )
    for (const movement of movementChunks.flat()) {
      const productId = variantToProduct.get(movement.variant_id)
      if (!productId) continue
      const dayKey = storeLocalDateKey(movement.created_at)
      const byDay = deltaByProductAndDay.get(productId) ?? new Map()
      byDay.set(dayKey, (byDay.get(dayKey) ?? 0) + movement.quantity_delta)
      deltaByProductAndDay.set(productId, byDay)
    }
  }

  // Units sold bucketed by (productId, store-local day) — non-void
  // orders only.
  const orders = await fetchAllRows((offset) => {
    let query = admin
      .from('orders')
      .select('id, placed_at, status')
      .gte('placed_at', windowStart)
      .lte('placed_at', windowEnd)
      .range(offset, offset + 999)
    if (brand) query = query.eq('brand', brand)
    return query
  })
  const liveOrders = orders.filter((o) => !VOID_STATUSES.has(o.status))
  const dayByOrderId = new Map(
    liveOrders.map((o) => [o.id, storeLocalDateKey(o.placed_at)]),
  )
  const liveOrderIds = liveOrders.map((o) => o.id)

  const unitsByProductAndDay = new Map<string, Map<string, number>>()
  if (liveOrderIds.length > 0) {
    const itemChunks = await Promise.all(
      chunkArray(liveOrderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
        fetchAllRows((offset) =>
          admin
            .from('order_items')
            .select('order_id, variant_id, quantity')
            .in('order_id', ids)
            .range(offset, offset + 999),
        ),
      ),
    )
    for (const item of itemChunks.flat()) {
      if (!item.variant_id) continue
      const productId = variantToProduct.get(item.variant_id)
      if (!productId) continue
      const dayKey = dayByOrderId.get(item.order_id)
      if (!dayKey) continue
      const byDay = unitsByProductAndDay.get(productId) ?? new Map()
      byDay.set(dayKey, (byDay.get(dayKey) ?? 0) + item.quantity)
      unitsByProductAndDay.set(productId, byDay)
    }
  }

  const result: ProductVelocitySignal[] = products.map((product) => {
    const currentStockOnHand = currentStockByProduct.get(product.id) ?? 0
    const deltaByDay = deltaByProductAndDay.get(product.id)
    const unitsByDay = unitsByProductAndDay.get(product.id)

    // Walk backward from the current on-hand snapshot to the start of
    // each of the last 30 full days (yesterday through 30 days ago) —
    // today itself is excluded from the average as an incomplete day,
    // but its so-far movements still need subtracting out first to land
    // on the true start-of-today balance.
    let cursor = currentStockOnHand - (deltaByDay?.get(today) ?? 0)
    let sumAll = 0
    let sumQualifying = 0
    let qualifyingDayCount = 0
    for (let n = 1; n <= VELOCITY_LOOKBACK_DAYS; n++) {
      const dayKey = daysAgo(n)
      cursor -= deltaByDay?.get(dayKey) ?? 0
      const unitsThatDay = unitsByDay?.get(dayKey) ?? 0
      sumAll += unitsThatDay
      if (cursor >= VELOCITY_WELL_STOCKED_THRESHOLD) {
        sumQualifying += unitsThatDay
        qualifyingDayCount += 1
      }
    }

    return {
      productId: product.id,
      productName: product.name,
      imageUrl: product.images[0] ?? null,
      currentStockOnHand,
      avgUnitsPerDay: sumAll / VELOCITY_LOOKBACK_DAYS,
      avgUnitsPerDayWhenWellStocked:
        qualifyingDayCount > 0 ? sumQualifying / qualifyingDayCount : null,
      qualifyingDayCount,
    }
  })

  productVelocityCache.set(cacheKey, result)
  return result
}

export const getProductVelocitySignals = createServerFn({ method: 'GET' })
  .validator(z.object({ brand: z.enum(STOREFRONT_BRANDS).optional() }))
  .handler(async ({ data }): Promise<ProductVelocitySignal[]> => {
    await requireStaff()
    return computeProductVelocitySignals(data.brand)
  })

/** Same thresholds the Restock Decisions table itself filters by (see
 *  product-analytics.tsx) — exported from here, the single source of
 *  truth, rather than duplicated, so the nav badge below can never
 *  silently drift from what the table actually shows. */
export const RESTOCK_MIN_AVG_PER_DAY = 5
export const RESTOCK_MAX_CURRENT_STOCK = 30

function isRestockDecision(signal: ProductVelocitySignal): boolean {
  return (
    signal.avgUnitsPerDayWhenWellStocked !== null &&
    signal.avgUnitsPerDayWhenWellStocked >= RESTOCK_MIN_AVG_PER_DAY &&
    signal.currentStockOnHand < RESTOCK_MAX_CURRENT_STOCK
  )
}

/**
 * Nav badge for "a product newly entered Restock Decisions" (see
 * restock_decision_sightings/restock_decision_view_state, 0095). Computed
 * fresh on every poll, no cron: diffs the live Restock Decisions list
 * (across all brands — the nav is a single sidebar, not per-brand) against
 * sightings already on record, upserting new ones and dropping stale ones
 * so a product that falls off and later comes back reads as new again.
 * Count returned is scoped to sightings newer than the last time any staff
 * viewed the page (markRestockDecisionsViewed) — already-seen ones don't
 * keep re-badging forever.
 */
export const getNewRestockDecisionCount = createServerFn({
  method: 'GET',
}).handler(async (): Promise<number> => {
  await requireStaff()
  const admin = getSupabaseAdminClient()

  const signals = await computeProductVelocitySignals()
  const currentIds = new Set(
    signals.filter(isRestockDecision).map((s) => s.productId),
  )

  const { data: existing, error: existingError } = await admin
    .from('restock_decision_sightings')
    .select('product_id')
  if (existingError) throw existingError
  const existingIds = new Set(existing.map((r) => r.product_id))

  const newlyAppeared = Array.from(currentIds).filter(
    (id) => !existingIds.has(id),
  )
  const droppedOff = Array.from(existingIds).filter((id) => !currentIds.has(id))

  await Promise.all([
    newlyAppeared.length > 0
      ? admin
          .from('restock_decision_sightings')
          .insert(newlyAppeared.map((product_id) => ({ product_id })))
      : Promise.resolve(),
    droppedOff.length > 0
      ? admin
          .from('restock_decision_sightings')
          .delete()
          .in('product_id', droppedOff)
      : Promise.resolve(),
  ])

  const { data: viewState, error: viewStateError } = await admin
    .from('restock_decision_view_state')
    .select('last_viewed_at')
    .eq('id', true)
    .single()
  if (viewStateError) throw viewStateError

  const { count, error: countError } = await admin
    .from('restock_decision_sightings')
    .select('product_id', { count: 'exact', head: true })
    .gt('first_flagged_at', viewState.last_viewed_at)
  if (countError) throw countError
  return count ?? 0
})

/** Clears the Product Analytics nav badge — called when the page itself
 *  loads, same "visiting the page marks it read" convention already used
 *  for order-email replies (see admin.tsx). */
export const markRestockDecisionsViewed = createServerFn({
  method: 'POST',
}).handler(async (): Promise<void> => {
  await requireStaff()
  const admin = getSupabaseAdminClient()
  const { error } = await admin
    .from('restock_decision_view_state')
    .update({ last_viewed_at: new Date().toISOString() })
    .eq('id', true)
  if (error) throw error
})

export interface ProductViewRow {
  productId: string
  productName: string
  imageUrl: string | null
  viewCount: number
  currentStockOnHand: number
}

export interface LowVisitorProductsResult {
  /** Mean views-per-product across every in-stock active product in scope
   *  for this range (zero-filled for a product with no product_view rows
   *  at all) — the threshold `products` below is filtered against. When
   *  collectionId is set, this is scoped to just that collection's
   *  products, so each collection's tab compares against its own baseline
   *  rather than the whole catalog's. */
  averageViews: number
  /** In-stock active products whose view count is below averageViews,
   *  ascending by view count (the least-viewed first) — includes products
   *  with zero views, which is exactly the case this tab exists to
   *  surface. Out-of-stock products are excluded entirely (see the
   *  function's own doc comment) rather than just flagged, since they
   *  can't be sold regardless of how much traffic they get. */
  products: ProductViewRow[]
}

const lowVisitorProductsCache = createTtlCache<LowVisitorProductsResult>(
  ANALYTICS_CACHE_TTL_MS,
)

/**
 * Product Analytics "Low Visitors" tab — active products getting
 * below-average storefront product-page views, so staff can see what's not
 * getting found/clicked (distinct from low sales, which could mean "seen
 * but not bought" rather than "never seen"). Views come from the
 * 'product_view' storefront_visits event (routes/products/$slug.tsx),
 * aggregated in Postgres the same way getVisitorAnalytics' countries/cities
 * breakdowns are (see get_product_view_counts,
 * 0100_product_view_counts.sql) rather than pulling every row into Node.
 *
 * Scoped to active, in-stock products only — a draft/archived product was
 * never reachable on the storefront and would always read as 0 views, and
 * an out-of-stock one can't be sold no matter how much traffic it gets, so
 * neither belongs in "needs more visibility" or in the average that
 * threshold is measured against. Online Store traffic only, by
 * construction (storefront_visits is only ever written by the storefront's
 * own page loads) — no channel filter, matching getVisitorAnalytics' same
 * reasoning.
 *
 * An optional collectionId scopes both the candidate list and the average
 * it's measured against to one collection (manual pins + rule matches —
 * see resolveCollectionProducts), so a "Graphic Tees" tab compares graphic
 * tees against each other instead of against the whole catalog.
 */
export const getLowVisitorProducts = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      brand: z.enum(STOREFRONT_BRANDS).optional(),
      collectionId: z.string().uuid().optional(),
    }),
  )
  .handler(async ({ data }): Promise<LowVisitorProductsResult> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}|${data.brand ?? 'all'}|${data.collectionId ?? 'all'}`
    const cached = lowVisitorProductsCache.get(cacheKey)
    if (cached) return cached

    const admin = getSupabaseAdminClient()
    const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(
      data.from,
      data.to,
    )

    const [
      { data: viewRows, error: viewError },
      activeProducts,
      collectionProductIds,
    ] = await Promise.all([
      admin.rpc('get_product_view_counts', {
        p_from: rangeStart,
        p_to: rangeEnd,
        p_brand: data.brand ?? null,
      }),
      fetchAllRows((offset) => {
        let query = admin
          .from('products')
          .select(
            'id, name, images, variants:product_variants(inventory(quantity_on_hand))',
          )
          .eq('status', 'active')
          .range(offset, offset + 999)
        if (data.brand) query = query.eq('brand', data.brand)
        return query
      }),
      data.collectionId
        ? resolveCollectionProducts(admin, data.collectionId).then(
            (m) => new Set(m.keys()),
          )
        : Promise.resolve(null),
    ])
    if (viewError) throw viewError

    const viewCountByProductId = new Map(
      viewRows.map((r) => [r.product_id, Number(r.view_count)]),
    )

    const inStockRows: ProductViewRow[] = activeProducts
      .filter((p) => !collectionProductIds || collectionProductIds.has(p.id))
      .map((p) => ({
        productId: p.id,
        productName: p.name,
        imageUrl: p.images[0] ?? null,
        viewCount: viewCountByProductId.get(p.id) ?? 0,
        currentStockOnHand: p.variants.reduce(
          (sum, v) =>
            sum + v.inventory.reduce((s, inv) => s + inv.quantity_on_hand, 0),
          0,
        ),
      }))
      .filter((r) => r.currentStockOnHand > 0)

    const averageViews =
      inStockRows.length > 0
        ? inStockRows.reduce((sum, r) => sum + r.viewCount, 0) /
          inStockRows.length
        : 0

    const result: LowVisitorProductsResult = {
      averageViews,
      products: inStockRows
        .filter((r) => r.viewCount < averageViews)
        .sort((a, b) => a.viewCount - b.viewCount),
    }
    lowVisitorProductsCache.set(cacheKey, result)
    return result
  })

export interface OrderProfitItemRow {
  productName: string
  variantLabel: string | null
  quantity: number
  lineTotalCents: number
  /** This item's share of the order's discount/fees/shipping/refund,
   *  allocated by its share of the order's total line_total_cents — same
   *  proportional-split technique already used for platform fees in
   *  ProductProfitRow (see the comment there). None of these are stored
   *  per line item; orders only track them at the order level. */
  discountCents: number
  netSalesCents: number
  costCents: number
  platformFeesCents: number
  shippingCents: number
  refundCents: number
  profitCents: number
  marginPct: number | null
}

export interface OrderProfitRow {
  id: string
  orderNumber: string
  customerName: string
  placedAt: string
  status: OrderStatus
  source: OrderSource
  grossSalesCents: number
  discountCents: number
  netSalesCents: number
  costCents: number
  /** Marketplace commission/service/transaction fees + withholding tax for a
   *  Shopee/TikTok Shop order (orders.platform_fees_cents) — 0 for
   *  storefront/admin orders. */
  platformFeesCents: number
  shippingCents: number
  refundCents: number
  profitCents: number
  marginPct: number | null
  items: OrderProfitItemRow[]
}

export interface OrderProfitListTotals {
  grossSalesCents: number
  discountCents: number
  netSalesCents: number
  costCents: number
  platformFeesCents: number
  shippingCents: number
  refundCents: number
  profitCents: number
  marginPct: number | null
}

export interface OrderProfitListResult {
  orders: OrderProfitRow[]
  total: number
  /** Summed across every order matching the filters/date range — not just
   *  the current page — so the table's totals row reflects the whole
   *  report, not only the 25 rows on screen. */
  totals: OrderProfitListTotals
}

/**
 * Builds the `.or()` filter string for matching an order by order_number or
 * its customer's name/email — PostgREST's or= syntax treats `,`/`(`/`)` as
 * structural, so those are stripped from the raw term (order numbers and
 * names essentially never contain them) and `%`/`_` are escaped so the
 * ilike stays an exact substring match rather than a pattern search.
 */
async function orderSearchFilter(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  rawSearchTerm: string,
): Promise<string> {
  const term = rawSearchTerm.replace(/[,()]/g, '').trim()
  const escaped = term.replace(/[%_]/g, '\\$&')
  const filters = [`order_number.ilike.%${escaped}%`]
  if (term) {
    const { data: matchingCustomers } = await admin
      .from('customers')
      .select('id')
      .or(`full_name.ilike.%${escaped}%,email.ilike.%${escaped}%`)
    const customerIds = (matchingCustomers ?? []).map((c) => c.id)
    if (customerIds.length > 0) {
      filters.push(`customer_id.in.(${customerIds.join(',')})`)
    }
  }
  return filters.join(',')
}

/**
 * Sums the same figures as one OrderProfitRow, but across every order
 * matching the filters — not just one page. Mirrors getOrderProfitList's own
 * per-order math exactly, just accumulated rather than kept per-row. Fetches
 * every matching order/item/return via fetchAllRows since a report's full
 * date range can run into the thousands, well past PostgREST's 1000-row
 * default cap.
 */
async function computeOrderProfitTotals(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  filters: {
    rangeStart: string
    rangeEnd: string
    channel?: OrderSource
    brand?: string
    status?: OrderStatus
    search?: string
  },
): Promise<OrderProfitListTotals> {
  const searchOrFilter = filters.search
    ? await orderSearchFilter(admin, filters.search)
    : null

  const orders = await fetchAllRows((offset) => {
    let q = admin
      .from('orders')
      .select(
        'id, status, source, subtotal_cents, discount_cents, shipping_cents, platform_fees_cents',
      )
      .gte('placed_at', filters.rangeStart)
      .lte('placed_at', filters.rangeEnd)
      .range(offset, offset + 999)
    if (filters.channel) q = q.eq('source', filters.channel)
    if (filters.brand) q = q.eq('brand', filters.brand)
    if (filters.status) q = q.eq('status', filters.status)
    if (searchOrFilter) q = q.or(searchOrFilter)
    return q
  })

  if (orders.length === 0) {
    return {
      grossSalesCents: 0,
      discountCents: 0,
      netSalesCents: 0,
      costCents: 0,
      platformFeesCents: 0,
      shippingCents: 0,
      refundCents: 0,
      profitCents: 0,
      marginPct: null,
    }
  }

  const liveOrders = orders.filter((o) => !VOID_STATUSES.has(o.status))
  const orderIds = liveOrders.map((o) => o.id)

  const [itemRows, returnRows] = await Promise.all([
    orderIds.length > 0
      ? Promise.all(
          chunkArray(orderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
            fetchAllRows((offset) =>
              admin
                .from('order_items')
                .select('order_id, variant_id, quantity, line_total_cents')
                .in('order_id', ids)
                .range(offset, offset + 999),
            ),
          ),
        ).then((chunks) => chunks.flat())
      : Promise.resolve([]),
    orderIds.length > 0
      ? Promise.all(
          chunkArray(orderIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
            fetchAllRows((offset) =>
              admin
                .from('order_financial_refunds')
                .select('order_id, refund_amount_cents')
                .eq('status', 'refunded')
                .in('order_id', ids)
                .range(offset, offset + 999),
            ),
          ),
        ).then((chunks) => chunks.flat())
      : Promise.resolve([]),
  ])

  const refundByOrderId = new Map<string, number>()
  for (const ret of returnRows) {
    refundByOrderId.set(
      ret.order_id,
      (refundByOrderId.get(ret.order_id) ?? 0) + (ret.refund_amount_cents ?? 0),
    )
  }

  const variantIds = Array.from(
    new Set(
      itemRows.map((i) => i.variant_id).filter((v): v is string => v !== null),
    ),
  )
  const variants =
    variantIds.length > 0
      ? await Promise.all(
          chunkArray(variantIds, ORDER_ID_CHUNK_SIZE).map((ids) =>
            fetchAllRows((offset) =>
              admin
                .from('product_variants')
                .select('id, cost_cents')
                .in('id', ids)
                .range(offset, offset + 999),
            ),
          ),
        ).then((chunks) => chunks.flat())
      : []
  const costByVariantId = new Map(variants.map((v) => [v.id, v.cost_cents]))

  const cogsByOrderId = new Map<string, number>()
  for (const item of itemRows) {
    const cost = item.variant_id
      ? (costByVariantId.get(item.variant_id) ?? 0) * item.quantity
      : 0
    cogsByOrderId.set(
      item.order_id,
      (cogsByOrderId.get(item.order_id) ?? 0) + cost,
    )
  }

  let grossSalesCents = 0
  let discountCents = 0
  let costCents = 0
  let platformFeesCents = 0
  let shippingCents = 0
  let refundCents = 0

  for (const order of liveOrders) {
    grossSalesCents += grossSalesCentsForOrder(order)
    discountCents += order.discount_cents
    costCents += cogsByOrderId.get(order.id) ?? 0
    platformFeesCents += order.platform_fees_cents
    shippingCents += order.shipping_cents
    refundCents += refundByOrderId.get(order.id) ?? 0
  }
  // Voided orders still carry a shipping_cents value on the row (never
  // charged, but not worth a special case to zero out) — matches
  // OrderProfitRow's own per-order voided-order shape above.
  for (const order of orders) {
    if (VOID_STATUSES.has(order.status)) shippingCents += order.shipping_cents
  }

  const netSalesCents = grossSalesCents - discountCents - refundCents
  const profitCents = netSalesCents - costCents - platformFeesCents

  return {
    grossSalesCents,
    discountCents,
    netSalesCents,
    costCents,
    platformFeesCents,
    shippingCents,
    refundCents,
    profitCents,
    marginPct:
      grossSalesCents > 0 ? (profitCents / grossSalesCents) * 100 : null,
  }
}

/**
 * Per-order breakdown for the Profit page's "Store Orders and their Profit"
 * table — same Gross Sales/Cost/Shipping/Refund/Profit/Margin columns as the
 * channel/product breakdowns above, just one row per order instead of
 * aggregated. Paginated at the database level (not fetch-everything-then-
 * slice like Best Sellers) since order volume here can run into the
 * thousands and each row needs its own order_items/variant/refund lookup.
 */
export const getOrderProfitList = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
      brand: z.string().optional(),
      status: z
        .enum([
          'pending_payment',
          'paid',
          'processing',
          'packed',
          'shipped',
          'delivered',
          'cancelled',
          'refunded',
          'failed',
        ])
        .optional(),
      /** Matches order_number or the customer's name/email — same
       *  ilike-with-escaped-wildcards pattern as every other search box in
       *  admin, so a literal % or _ in someone's name stays an exact match. */
      search: z.string().optional(),
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(1).max(100).default(25),
      tz: z.enum(['ph', 'la']).default('ph'),
    }),
  )
  .handler(async ({ data }): Promise<OrderProfitListResult> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const { start: rangeStart, end: rangeEnd } = reportRangeToUtcBounds(
      data.from,
      data.to,
      data.tz,
    )
    const searchTerm = data.search?.trim() || undefined

    let query = admin
      .from('orders')
      .select(
        'id, order_number, customer_id, placed_at, status, source, subtotal_cents, discount_cents, shipping_cents, platform_fees_cents',
        { count: 'exact' },
      )
      .gte('placed_at', rangeStart)
      .lte('placed_at', rangeEnd)
      .order('placed_at', { ascending: false })
    if (data.channel) query = query.eq('source', data.channel)
    if (data.brand) query = query.eq('brand', data.brand)
    if (data.status) query = query.eq('status', data.status)
    if (searchTerm) {
      query = query.or(await orderSearchFilter(admin, searchTerm))
    }

    const offset = (data.page - 1) * data.pageSize
    query = query.range(offset, offset + data.pageSize - 1)

    const { data: orders, count, error } = await query
    if (error) throw error

    const totals = await computeOrderProfitTotals(admin, {
      rangeStart,
      rangeEnd,
      channel: data.channel,
      brand: data.brand,
      status: data.status,
      search: searchTerm,
    })

    if (orders.length === 0) return { orders: [], total: count ?? 0, totals }

    const orderIds = orders.map((o) => o.id)
    const customerIds = Array.from(new Set(orders.map((o) => o.customer_id)))

    const [customersRes, itemsRes, returnsRes] = await Promise.all([
      admin
        .from('customers')
        .select('id, full_name, email')
        .in('id', customerIds),
      admin
        .from('order_items')
        .select(
          'order_id, variant_id, quantity, product_name_snapshot, variant_label_snapshot, line_total_cents',
        )
        .in('order_id', orderIds),
      admin
        .from('order_financial_refunds')
        .select('order_id, refund_amount_cents')
        .eq('status', 'refunded')
        .in('order_id', orderIds),
    ])
    if (customersRes.error) throw customersRes.error
    if (itemsRes.error) throw itemsRes.error
    if (returnsRes.error) throw returnsRes.error

    const customerById = new Map(customersRes.data.map((c) => [c.id, c]))

    const refundByOrderId = new Map<string, number>()
    for (const ret of returnsRes.data) {
      const current = refundByOrderId.get(ret.order_id) ?? 0
      refundByOrderId.set(
        ret.order_id,
        current + (ret.refund_amount_cents ?? 0),
      )
    }

    const variantIds = Array.from(
      new Set(
        itemsRes.data
          .map((i) => i.variant_id)
          .filter((v): v is string => v !== null),
      ),
    )
    const variants =
      variantIds.length > 0
        ? await fetchAllRows((rangeOffset) =>
            admin
              .from('product_variants')
              .select('id, cost_cents')
              .in('id', variantIds)
              .range(rangeOffset, rangeOffset + 999),
          )
        : []
    const costByVariantId = new Map(variants.map((v) => [v.id, v.cost_cents]))

    const cogsByOrderId = new Map<string, number>()
    for (const item of itemsRes.data) {
      const cost = item.variant_id
        ? (costByVariantId.get(item.variant_id) ?? 0)
        : 0
      const current = cogsByOrderId.get(item.order_id) ?? 0
      cogsByOrderId.set(item.order_id, current + cost * item.quantity)
    }

    const orderById = new Map(orders.map((o) => [o.id, o]))
    const orderLineTotalById = new Map<string, number>()
    for (const item of itemsRes.data) {
      orderLineTotalById.set(
        item.order_id,
        (orderLineTotalById.get(item.order_id) ?? 0) + item.line_total_cents,
      )
    }

    const itemsByOrderId = new Map<string, OrderProfitItemRow[]>()
    for (const item of itemsRes.data) {
      const cost = item.variant_id
        ? (costByVariantId.get(item.variant_id) ?? 0) * item.quantity
        : 0
      const order = orderById.get(item.order_id)
      const orderLineTotal = orderLineTotalById.get(item.order_id) ?? 0
      const share =
        order && orderLineTotal > 0 ? item.line_total_cents / orderLineTotal : 0
      const itemDiscountCents = order
        ? Math.round(order.discount_cents * share)
        : 0
      const itemFeesCents = order
        ? Math.round(order.platform_fees_cents * share)
        : 0
      const itemShippingCents = order
        ? Math.round(order.shipping_cents * share)
        : 0
      const itemRefundCents = Math.round(
        (refundByOrderId.get(item.order_id) ?? 0) * share,
      )
      const netSalesCents =
        item.line_total_cents - itemDiscountCents - itemRefundCents
      const profitCents = netSalesCents - cost - itemFeesCents

      const list = itemsByOrderId.get(item.order_id) ?? []
      list.push({
        productName: item.product_name_snapshot,
        variantLabel: item.variant_label_snapshot,
        quantity: item.quantity,
        lineTotalCents: item.line_total_cents,
        discountCents: itemDiscountCents,
        netSalesCents,
        costCents: cost,
        platformFeesCents: itemFeesCents,
        shippingCents: itemShippingCents,
        refundCents: itemRefundCents,
        profitCents,
        marginPct:
          item.line_total_cents > 0
            ? (profitCents / item.line_total_cents) * 100
            : null,
      })
      itemsByOrderId.set(item.order_id, list)
    }

    const rows: OrderProfitRow[] = orders.map((order) => {
      const isVoid = VOID_STATUSES.has(order.status)
      const customer = customerById.get(order.customer_id)
      const refundCents = refundByOrderId.get(order.id) ?? 0
      const items = itemsByOrderId.get(order.id) ?? []

      if (isVoid) {
        return {
          id: order.id,
          orderNumber: order.order_number,
          customerName: customer?.full_name ?? customer?.email ?? 'Guest',
          placedAt: order.placed_at,
          status: order.status,
          source: order.source,
          grossSalesCents: 0,
          discountCents: 0,
          netSalesCents: 0,
          costCents: 0,
          platformFeesCents: 0,
          shippingCents: order.shipping_cents,
          refundCents,
          profitCents: 0,
          marginPct: null,
          items,
        }
      }

      const grossSalesCents = grossSalesCentsForOrder(order)
      const netSalesCents = grossSalesCents - order.discount_cents - refundCents
      const costCents = cogsByOrderId.get(order.id) ?? 0
      const profitCents = netSalesCents - costCents - order.platform_fees_cents

      return {
        id: order.id,
        orderNumber: order.order_number,
        customerName: customer?.full_name ?? customer?.email ?? 'Guest',
        placedAt: order.placed_at,
        status: order.status,
        source: order.source,
        grossSalesCents,
        discountCents: order.discount_cents,
        netSalesCents,
        costCents,
        platformFeesCents: order.platform_fees_cents,
        shippingCents: order.shipping_cents,
        refundCents,
        profitCents,
        marginPct:
          grossSalesCents > 0 ? (profitCents / grossSalesCents) * 100 : null,
        items,
      }
    })

    return { orders: rows, total: count ?? 0, totals }
  })

export interface LocationSalesRow {
  city: string
  province: string | null
  orderCount: number
  grossSalesCents: number
}

const locationSalesCache = createTtlCache<LocationSalesRow[]>(
  ANALYTICS_CACHE_TTL_MS,
)

export const getSalesByLocation = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
      brand: z.string().optional(),
    }),
  )
  .handler(async ({ data }): Promise<LocationSalesRow[]> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}|${data.channel ?? 'all'}|${data.brand ?? 'all'}`
    const cached = locationSalesCache.get(cacheKey)
    if (cached) return cached

    const admin = getSupabaseAdminClient()
    const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(
      data.from,
      data.to,
    )

    const orders = await fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select(
          'status, source, subtotal_cents, shipping_cents, shipping_address',
        )
        .gte('placed_at', rangeStart)
        .lte('placed_at', rangeEnd)
        .range(offset, offset + 999)
      if (data.channel) query = query.eq('source', data.channel)
      if (data.brand) query = query.eq('brand', data.brand)
      return query
    })
    const liveOrders = orders.filter((o) => !VOID_STATUSES.has(o.status))

    // TikTok Shop's API doesn't expose buyer city/province to sellers (comes
    // back as empty strings) — only Online Store orders reliably carry this.
    // Skipping unidentified addresses rather than lumping them into a fake
    // "Unknown" location that would otherwise dominate the ranking.
    const buckets = new Map<
      string,
      {
        city: string
        province: string | null
        orderCount: number
        grossSalesCents: number
      }
    >()
    for (const order of liveOrders) {
      const address = order.shipping_address
      const city = typeof address.city === 'string' ? address.city.trim() : ''
      if (!city) continue
      const rawProvince =
        typeof address.province === 'string' ? address.province.trim() : ''
      const province = rawProvince || null
      const key = `${city}|${province ?? ''}`
      const bucket = buckets.get(key) ?? {
        city,
        province,
        orderCount: 0,
        grossSalesCents: 0,
      }
      bucket.orderCount += 1
      bucket.grossSalesCents += grossSalesCentsForOrder(order)
      buckets.set(key, bucket)
    }

    const result = Array.from(buckets.values()).sort(
      (a, b) => b.grossSalesCents - a.grossSalesCents,
    )
    locationSalesCache.set(cacheKey, result)
    return result
  })

export interface VisitorCountryRow {
  /** ISO country code (e.g. "SG"), null for visits with no geo header
   *  (always the case in local dev; rare in production). */
  country: string | null
  countryName: string
  uniqueVisitors: number
  pageViews: number
}

export interface VisitorCityRow {
  city: string
  /** Vercel's city header can arrive without a country in rare cases —
   *  kept nullable rather than assumed present, same as VisitorCountryRow. */
  country: string | null
  countryName: string
  uniqueVisitors: number
  pageViews: number
}

export interface VisitorAnalytics {
  uniqueVisitors: number
  pageViews: number
  previousUniqueVisitors: number
  previousPageViews: number
  countries: VisitorCountryRow[]
  /** City-level breakdown — visits with no detected city are skipped
   *  rather than lumped into a fake "Unknown" city (city detection is
   *  less reliable than country, so that bucket would dominate and add
   *  little), same precedent as getSalesByLocation's city skip above. */
  cities: VisitorCityRow[]
}

const visitorAnalyticsCache = createTtlCache<VisitorAnalytics>(
  ANALYTICS_CACHE_TTL_MS,
)

const countryDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' })

function countryName(code: string | null): string {
  if (!code) return 'Unknown'
  try {
    return countryDisplayNames.of(code) ?? code
  } catch {
    return code
  }
}

/**
 * Online Store traffic only, by construction — storefront_visits is only
 * ever written by the storefront's own page loads (see
 * server/analytics/track.ts); Shopee/TikTok/Lazada shoppers never load our
 * pages, so no channel filter is needed here the way sales analytics needs
 * one.
 */
export const getVisitorAnalytics = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      brand: z.string().optional(),
    }),
  )
  .handler(async ({ data }): Promise<VisitorAnalytics> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}|${data.brand ?? 'all'}`
    const cached = visitorAnalyticsCache.get(cacheKey)
    if (cached) return cached

    const admin = getSupabaseAdminClient()
    const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(
      data.from,
      data.to,
    )
    const prev = previousPeriod(data.from, data.to)
    const { start: prevStart, end: prevEnd } = storeRangeToUtcBounds(
      prev.from,
      prev.to,
    )
    const brand = data.brand ?? null

    // Aggregated in Postgres (see get_visitor_totals/countries/cities in
    // migrations) rather than pulling every matching storefront_visits row
    // into Node — at real traffic volume (hundreds of thousands of rows)
    // paging through them all here to count in memory was the page's main
    // slowness; a GROUP BY over the same (event_type, created_at)-indexed
    // rows is a single fast round trip instead.
    const [totals, previousTotals, countryRows, cityRows] = await Promise.all([
      admin.rpc('get_visitor_totals', {
        p_from: rangeStart,
        p_to: rangeEnd,
        p_brand: brand,
      }),
      admin.rpc('get_visitor_totals', {
        p_from: prevStart,
        p_to: prevEnd,
        p_brand: brand,
      }),
      admin.rpc('get_visitor_countries', {
        p_from: rangeStart,
        p_to: rangeEnd,
        p_brand: brand,
      }),
      admin.rpc('get_visitor_cities', {
        p_from: rangeStart,
        p_to: rangeEnd,
        p_brand: brand,
      }),
    ])
    if (totals.error) throw totals.error
    if (previousTotals.error) throw previousTotals.error
    if (countryRows.error) throw countryRows.error
    if (cityRows.error) throw cityRows.error

    const countries: VisitorCountryRow[] = countryRows.data
      .map((row) => ({
        country: row.country,
        countryName: countryName(row.country),
        uniqueVisitors: row.unique_visitors,
        pageViews: row.page_views,
      }))
      .sort((a, b) => b.uniqueVisitors - a.uniqueVisitors)

    const cities: VisitorCityRow[] = cityRows.data
      .map((row) => ({
        city: row.city,
        country: row.country,
        countryName: countryName(row.country),
        uniqueVisitors: row.unique_visitors,
        pageViews: row.page_views,
      }))
      .sort((a, b) => b.uniqueVisitors - a.uniqueVisitors)

    const result: VisitorAnalytics = {
      uniqueVisitors: totals.data[0]?.unique_visitors ?? 0,
      pageViews: totals.data[0]?.page_views ?? 0,
      previousUniqueVisitors: previousTotals.data[0]?.unique_visitors ?? 0,
      previousPageViews: previousTotals.data[0]?.page_views ?? 0,
      countries,
      cities,
    }
    visitorAnalyticsCache.set(cacheKey, result)
    return result
  })

export interface ConversionRateByCountryRow {
  country: string
  countryName: string
  visitors: number
  orders: number
  /** null when a country has orders but zero recorded visits (e.g. an
   *  order placed before visit tracking existed, or a manual admin order)
   *  — division by zero has no meaningful rate, not 0% or Infinity. */
  conversionRate: number | null
}

/**
 * Deliberately only returns countries with at least one real order —
 * unlike getVisitorAnalytics' countries list (every country that sent so
 * much as one page view), which is dominated by confirmed bot/scraper
 * traffic that never converts (see the bot-traffic investigation: ~65% of
 * "visitors" some days are non-PH datacenter IPs with a ~1.0 pages/visitor
 * ratio). Filtering to orders-only is a cheap, no-config way to get a
 * conversion-rate-by-country view that isn't swamped by that noise,
 * without needing bot detection to actually be wired up first.
 */
export const getConversionRateByCountry = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      brand: z.enum(STOREFRONT_BRANDS).optional(),
    }),
  )
  .handler(async ({ data }): Promise<ConversionRateByCountryRow[]> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(
      data.from,
      data.to,
    )
    const brand = data.brand ?? null

    // Paged — a plain select stops at PostgREST's 1000-row cap, which made
    // this table show exactly 1000 PH orders once a month passed that.
    const [countryRows, storefrontOrders] = await Promise.all([
      admin.rpc('get_visitor_countries', {
        p_from: rangeStart,
        p_to: rangeEnd,
        p_brand: brand,
      }),
      fetchAllRows((offset) => {
        let query = admin
          .from('orders')
          .select('id, shipping_address')
          .eq('source', 'storefront')
          .not('status', 'in', '(cancelled,failed)')
          .gte('placed_at', rangeStart)
          .lte('placed_at', rangeEnd)
          .order('id')
          .range(offset, offset + 999)
        if (brand) query = query.eq('brand', brand)
        return query
      }),
    ])
    if (countryRows.error) throw countryRows.error

    const visitorsByCountry = new Map(
      countryRows.data.map((row) => [row.country, row.unique_visitors]),
    )

    // shipping_address.country is absent on orders placed before
    // international shipping existed — same "treat missing as PH"
    // convention as OrderShippingAddress's own doc comment.
    const ordersByCountry = new Map<string, number>()
    for (const order of storefrontOrders) {
      const address = order.shipping_address as { country?: string } | null
      const country = address?.country ?? 'PH'
      ordersByCountry.set(country, (ordersByCountry.get(country) ?? 0) + 1)
    }

    return Array.from(ordersByCountry.entries())
      .map(([country, orders]) => {
        const visitors = visitorsByCountry.get(country) ?? 0
        return {
          country,
          countryName: countryName(country),
          visitors,
          orders,
          conversionRate: visitors > 0 ? (orders / visitors) * 100 : null,
        }
      })
      .sort((a, b) => b.orders - a.orders)
  })

export interface InventoryValueRow {
  productId: string
  productName: string
  productImage: string | null
  quantityOnHand: number
  inventoryValueCents: number
  retailValueCents: number
  /** True if at least one of this product's variants has no cost_cents set
   *  — its inventoryValueCents is understated (that variant's units
   *  contribute to quantityOnHand/retailValueCents but count as 0 cost). */
  hasMissingCost: boolean
}

export interface InventoryValueReport {
  rows: InventoryValueRow[]
  totalUnits: number
  totalInventoryValueCents: number
  totalRetailValueCents: number
  /** Count of rows in `rows` with hasMissingCost — surfaced so the page can
   *  warn that the total is a floor, not the true figure, when non-zero. */
  productsMissingCost: number
}

/**
 * Total value of physical stock on hand, grouped by product — "inventory
 * value" uses each variant's cost_cents (what it cost to acquire), "retail
 * value" uses price_cents (what it'd sell for at full price). Deliberately
 * counts quantity_on_hand, not quantity_available — stock reserved against
 * a pending order is still physically yours and still has value; only
 * quantity actually shipped out (via commit_variant_stock) stops counting.
 * Zero-stock products are dropped rather than shown as a 0-value row.
 */
export const getInventoryValueReport = createServerFn({ method: 'GET' })
  .validator(z.object({ brand: z.enum(STOREFRONT_BRANDS).optional() }))
  .handler(async ({ data }): Promise<InventoryValueReport> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const variants = await fetchAllRows((offset) => {
      let query = admin
        .from('product_variants')
        .select(
          'cost_cents, price_cents, product:products!inner(id, name, images, brand), inventory(quantity_on_hand)',
        )
        .range(offset, offset + 999)
      if (data.brand) query = query.eq('product.brand', data.brand)
      return query
    })

    const byProduct = new Map<string, InventoryValueRow>()
    for (const v of variants) {
      const qty = v.inventory.reduce((sum, i) => sum + i.quantity_on_hand, 0)
      if (qty === 0) continue

      const row = byProduct.get(v.product.id) ?? {
        productId: v.product.id,
        productName: v.product.name,
        productImage: v.product.images[0] ?? null,
        quantityOnHand: 0,
        inventoryValueCents: 0,
        retailValueCents: 0,
        hasMissingCost: false,
      }
      row.quantityOnHand += qty
      row.retailValueCents += qty * v.price_cents
      if (v.cost_cents !== null) {
        row.inventoryValueCents += qty * v.cost_cents
      } else {
        row.hasMissingCost = true
      }
      byProduct.set(v.product.id, row)
    }

    const rows = Array.from(byProduct.values()).sort(
      (a, b) => b.inventoryValueCents - a.inventoryValueCents,
    )

    return {
      rows,
      totalUnits: rows.reduce((sum, r) => sum + r.quantityOnHand, 0),
      totalInventoryValueCents: rows.reduce(
        (sum, r) => sum + r.inventoryValueCents,
        0,
      ),
      totalRetailValueCents: rows.reduce(
        (sum, r) => sum + r.retailValueCents,
        0,
      ),
      productsMissingCost: rows.filter((r) => r.hasMissingCost).length,
    }
  })

// ============================================================================
// Cancellation highlights — the admin Home's compact version of the
// Cancelled & Returns page's "Cancellation Reasons by Channel" section:
// Failed Delivery and Out of Stock counts per channel. Failed Delivery is
// every parcel that came back undelivered: website orders cancelled as a
// failed delivery or scanned back on Returned Items, TikTok's "Package
// delivery failed", and Shopee orders cancelled after shipping. Narrow
// columns only (no items/customer joins) so it stays cheap on Home.
// ============================================================================

export interface CancellationHighlightsResult {
  channels: {
    source: OrderSource
    totalCancelled: number
    failedDelivery: number
    outOfStock: number
    /** Order totals (total_cents, same basis as the Cancelled & Returns
     *  page's failed-delivery amount) — the value of parcels that came back
     *  and the sales lost to out-of-stock cancellations. */
    failedDeliveryCents: number
    outOfStockCents: number
  }[]
}

export const getCancellationHighlights = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      brand: z.string().optional(),
      channel: z
        .enum(['storefront', 'admin', 'tiktok_shop', 'shopee', 'lazada'])
        .optional(),
    }),
  )
  .handler(async ({ data }): Promise<CancellationHighlightsResult> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const { start, end } = storeRangeToUtcBounds(data.from, data.to)

    const rows = await fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select(
          'id, source, cancellation_reason, cancellation_detail, cancelled_at, total_cents',
        )
        .eq('status', 'cancelled')
        .gte('cancelled_at', start)
        .lte('cancelled_at', end)
        .range(offset, offset + 999)
      if (data.brand) query = query.eq('brand', data.brand)
      if (data.channel) query = query.eq('source', data.channel)
      return query
    })
    // Shopee gives no reason when it cancels; one cancelled after the
    // parcel shipped is a failed delivery coming back.
    const shopeeShipped = await shippedBeforeCancelIds(
      admin,
      rows.filter((r) => isShopeeShippedCancel(r, true)),
    )

    // Website parcels staff scanned back on Returned Items are failed
    // deliveries too, though the order itself is left open (scanning
    // doesn't cancel it). Counted on the scan day; skipped when the order
    // was cancelled as a failed delivery (already counted above, or on its
    // own cancel day) or is a buyer return.
    const scans =
      !data.channel || data.channel === 'storefront' || data.channel === 'admin'
        ? await fetchAllRows((offset) =>
            admin
              .from('returned_parcel_scans')
              .select('order_id')
              .gte('scanned_at', start)
              .lte('scanned_at', end)
              .range(offset, offset + 999),
          )
        : []
    const scannedOrders: { source: OrderSource; total_cents: number }[] = []
    for (const chunk of chunkArray(
      scans.map((sc) => sc.order_id),
      200,
    )) {
      let query = admin
        .from('orders')
        .select('id, source, status, cancellation_reason, total_cents')
        .in('id', chunk)
        .in('source', ['storefront', 'admin'])
      if (data.brand) query = query.eq('brand', data.brand)
      if (data.channel) query = query.eq('source', data.channel)
      const [{ data: orders, error }, { data: returns, error: returnsError }] =
        await Promise.all([
          query,
          admin
            .from('returns')
            .select('order_id')
            .in('order_id', chunk)
            .neq('status', 'rejected'),
        ])
      if (error) throw error
      if (returnsError) throw returnsError
      const buyerReturns = new Set(returns.map((r) => r.order_id))
      for (const o of orders) {
        if (buyerReturns.has(o.id)) continue
        if (
          o.status === 'cancelled' &&
          o.cancellation_reason === 'failed_delivery'
        )
          continue
        scannedOrders.push(o)
      }
    }

    const sources: OrderSource[] = data.channel
      ? [data.channel]
      : ['storefront', 'tiktok_shop', 'shopee']
    const byChannel = new Map(
      sources.map((source) => [
        source,
        {
          source,
          totalCancelled: 0,
          failedDelivery: 0,
          outOfStock: 0,
          failedDeliveryCents: 0,
          outOfStockCents: 0,
        },
      ]),
    )
    for (const row of rows) {
      const entry = byChannel.get(row.source)
      if (!entry) continue
      entry.totalCancelled += 1
      if (
        isRtsOrder({ ...row, status: 'cancelled' }, shopeeShipped.has(row.id))
      ) {
        entry.failedDelivery += 1
        entry.failedDeliveryCents += row.total_cents
      } else if (row.cancellation_reason === 'out_of_stock') {
        entry.outOfStock += 1
        entry.outOfStockCents += row.total_cents
      }
    }
    for (const o of scannedOrders) {
      // Admin (manual) orders sit with the Online Store on Home.
      const entry =
        byChannel.get(o.source) ??
        (o.source === 'admin' ? byChannel.get('storefront') : undefined)
      if (!entry) continue
      entry.failedDelivery += 1
      entry.failedDeliveryCents += o.total_cents
    }
    return { channels: Array.from(byChannel.values()) }
  })
