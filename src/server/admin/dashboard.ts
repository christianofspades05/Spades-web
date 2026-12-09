import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import {
  previousPeriod,
  storeLocalDateKey,
  storeLocalHour,
  storeLocalHourKey,
  storeRangeToUtcBounds,
} from '#/lib/utils/date-range'
import { fetchAllRows } from '#/lib/utils/paginate'
import { computeMonthlyCohorts } from '#/lib/analytics/customer-cohorts'
import type { MonthlyCohortRow } from '#/lib/analytics/customer-cohorts'

const VOID_STATUSES = new Set(['cancelled', 'failed'])

/**
 * What an order actually earns the store. For TikTok Shop that's what the
 * customer paid (total_cents) plus TikTok's own vouchers
 * (platform_discount_cents) — TikTok funds those and pays them back to us,
 * so leaving them out understated TikTok sales on Home.
 */
function withEarnedTotal<
  T extends {
    total_cents: number
    source: string
    platform_discount_cents: number | null
  },
>(order: T): T {
  return order.source === 'tiktok_shop'
    ? {
        ...order,
        total_cents: order.total_cents + (order.platform_discount_cents ?? 0),
      }
    : order
}

interface BucketPoint {
  label: string
  orders: number
  salesCents: number
  visitors: number
  storefrontOrders: number
  /** True for an hour bucket on "Today" that hasn't happened yet (store-
   *  local time) — distinct from an elapsed hour that genuinely had zero
   *  orders. Lets callers render "no data yet" as a gap instead of a
   *  misleading drop to 0. Always false for day buckets and for the
   *  previous period (its hours have all already elapsed). */
  isFuture: boolean
}

/**
 * Buckets one period's orders/visits by hour (single-day range) or by day
 * (anything wider) — shared between the current and previous period so the
 * dashboard's comparison overlay lines up bucket-for-bucket (e.g. "this hour
 * today" against "the same hour yesterday").
 */
function bucketPeriod(
  fromDate: string,
  toDate: string,
  isSingleDay: boolean,
  orders: {
    placed_at: string
    total_cents: number
    status: string
    source: string
  }[],
  // Per-bucket unique-visitor counts, already aggregated in Postgres (see
  // get_visitor_bucket_counts) — keyed the same way bucketKeyOf below
  // computes a key from a raw timestamp, so a plain lookup replaces what
  // used to be an in-memory per-bucket Set built by scanning every row.
  visitorCountsByKey: Map<string, number>,
  // Narrows orders/salesCents to one channel (see getDashboardAnalytics's
  // `channel` param) — storefrontOrders stays unfiltered by this: it's
  // already its own deliberately storefront-only figure for conversion
  // rate, unrelated to which channel the merchant is browsing sales for.
  channel?: string,
  // The current store-local hour (0-23), passed ONLY when bucketing the
  // CURRENT period's "Today" — marks every hour after it as isFuture. Left
  // undefined for the previous period's buckets (always fully elapsed) and
  // for day-bucketed ranges (today's own bucket is dropped entirely
  // upstream by excludeTodayFromComparison instead).
  nowHour?: number,
): BucketPoint[] {
  const bucketKeyOf = (iso: string) =>
    isSingleDay ? storeLocalHourKey(iso) : storeLocalDateKey(iso)

  const keys: string[] = []
  const labels: string[] = []
  if (isSingleDay) {
    for (let hour = 0; hour < 24; hour++) {
      const hh = String(hour).padStart(2, '0')
      keys.push(`${fromDate}T${hh}`)
      labels.push(
        new Date(`${fromDate}T${hh}:00:00`).toLocaleTimeString('en-US', {
          hour: 'numeric',
        }),
      )
    }
  } else {
    for (
      const d = new Date(`${fromDate}T00:00:00Z`);
      d <= new Date(`${toDate}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1)
    ) {
      const key = d.toISOString().slice(0, 10)
      keys.push(key)
      labels.push(key)
    }
  }

  const indexByKey = new Map(keys.map((key, i) => [key, i]))
  const points: BucketPoint[] = keys.map((key, i) => ({
    label: labels[i],
    orders: 0,
    salesCents: 0,
    visitors: visitorCountsByKey.get(key) ?? 0,
    storefrontOrders: 0,
    isFuture: isSingleDay && nowHour !== undefined && i > nowHour,
  }))

  for (const order of orders) {
    const idx = indexByKey.get(bucketKeyOf(order.placed_at))
    if (idx === undefined) continue
    const point = points[idx]
    const isVoid = VOID_STATUSES.has(order.status)
    if (!isVoid) {
      if (!channel || order.source === channel) {
        point.orders += 1
        point.salesCents += order.total_cents
      }
      if (order.source === 'storefront') point.storefrontOrders += 1
    }
  }

  return points
}

export interface DailyPoint {
  date: string
  /** Null when this bucket is an hour on "Today" that hasn't happened yet
   *  (see BucketPoint.isFuture) — distinct from a real, elapsed bucket that
   *  had zero orders. Same for salesCents/visitors below. */
  orders: number | null
  salesCents: number | null
  visitors: number | null
  /** True for a not-yet-elapsed hour on "Today" — lets chart callers render
   *  a gap instead of a misleading drop to 0/flat line. Always false for
   *  day buckets and for every previous-period bucket. */
  isFuture: boolean
  conversionRate: number | null
  /** salesCents / orders for this bucket, rounded to the nearest cent — null
   *  once orders is 0, same "nothing to divide by" convention
   *  conversionRate already uses. */
  aovCents: number | null
  previousOrders: number
  previousSalesCents: number
  previousVisitors: number
  previousConversionRate: number | null
  previousAovCents: number | null
}

export interface DashboardAnalytics {
  range: { from: string; to: string }
  sales: { cents: number; previousCents: number }
  orders: { count: number; previousCount: number }
  visitors: { count: number; previousCount: number }
  conversionRate: { rate: number | null; previousRate: number | null }
  /** Average order value — sales.cents / orders.count over the whole
   *  selected range, not a per-bucket average of the daily figures (which
   *  would over-weight low-order days). Null once orders.count is 0. */
  averageOrderValue: { cents: number | null; previousCents: number | null }
  /** Cash on Delivery vs. Online Payment, Online Store orders only —
   *  TikTok/Shopee/Lazada never offer COD through us, so mixing them in
   *  would misrepresent the split. Not affected by the Channel filter,
   *  same as conversionRate above. */
  paymentMethodSplit: {
    cod: { salesCents: number; orderCount: number }
    online: { salesCents: number; orderCount: number }
  }
  daily: DailyPoint[]
}

export const getDashboardAnalytics = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      from: z.string(),
      to: z.string(),
      brand: z.string().optional(),
      channel: z.string().optional(),
    }),
  )
  .handler(async ({ data }): Promise<DashboardAnalytics> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const prev = previousPeriod(data.from, data.to)
    const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(
      data.from,
      data.to,
    )
    const { start: prevStart, end: prevEnd } = storeRangeToUtcBounds(
      prev.from,
      prev.to,
    )

    // A single-day range (e.g. "Today") gets bucketed by hour instead of by
    // day — one data point for the whole day would be a flat, useless
    // chart. Anything wider stays bucketed by day, same as before.
    const isSingleDay = data.from === data.to
    const brand = data.brand ?? null

    // A multi-day range ending on today includes a handful of hours of
    // real data for today, compared bucket-for-bucket against a FULL
    // previous-period day — which made today's trend point (and the
    // top-level previous-period totals) look like a cliff that isn't
    // real, just "today isn't over yet" (confirmed live: a day with 162
    // real previous-period orders made a 22-orders-so-far today read as an
    // 86% drop). Scoped to the multi-day case: a whole day can just be
    // dropped from both sides without losing the comparison entirely.
    const todayKey = storeLocalDateKey(new Date().toISOString())
    const excludeTodayFromComparison = !isSingleDay && data.to === todayKey
    const comparisonPrevEnd = excludeTodayFromComparison
      ? (() => {
          const d = new Date(`${prev.to}T00:00:00Z`)
          d.setUTCDate(d.getUTCDate() - 1)
          return d.toISOString().slice(0, 10)
        })()
      : prev.to

    // The single-day "Today" view has the same problem, but can't drop the
    // previous day entirely — it's the whole comparison. Clips yesterday
    // to the exact same moment instead (now minus 24h), hour-for-hour
    // rather than whole-day-for-whole-day, so "so far today" only ever
    // compares against "the same stretch of yesterday" — confirmed live as
    // the same misleading-cliff shape as the multi-day case above (19
    // orders a few hours into today read as down 71% against all of
    // yesterday). The trend chart's dashed previous-day line still plots
    // yesterday's FULL hourly shape further down (previousBuckets, built
    // from the unclipped previousOrders/previousVisitorBuckets) — only the
    // top-level summary totals below need this clipped comparison.
    const viewingToday = isSingleDay && data.to === todayKey
    const nowMinus24hIso = new Date(
      Date.now() - 24 * 60 * 60 * 1000,
    ).toISOString()

    // Visitor counts are aggregated in Postgres (get_visitor_totals/
    // get_visitor_bucket_counts) rather than pulled row-by-row into Node —
    // storefront_visits can run into the hundreds of thousands of rows for
    // a "this month"-wide range, which used to mean 300+ sequential paged
    // fetches here and was the direct cause of this page's "fetch failed"
    // on anything wider than a single day (Today's small row count masked
    // it). Orders stays a plain row fetch — order volume is a couple
    // orders of magnitude smaller, not worth the same treatment.
    const [
      currentOrdersRaw,
      previousOrdersRaw,
      currentVisitorTotals,
      previousVisitorTotals,
      currentVisitorBuckets,
      previousVisitorBuckets,
    ] = await Promise.all([
      fetchAllRows((offset) => {
        let query = admin
          .from('orders')
          .select(
            'placed_at, total_cents, platform_discount_cents, status, source, is_cod',
          )
          .gte('placed_at', rangeStart)
          .lte('placed_at', rangeEnd)
          .range(offset, offset + 999)
        if (data.brand) query = query.eq('brand', data.brand)
        return query
      }),
      fetchAllRows((offset) => {
        let query = admin
          .from('orders')
          .select(
            'placed_at, total_cents, platform_discount_cents, status, source',
          )
          .gte('placed_at', prevStart)
          .lte('placed_at', prevEnd)
          .range(offset, offset + 999)
        if (data.brand) query = query.eq('brand', data.brand)
        return query
      }),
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
      admin.rpc('get_visitor_bucket_counts', {
        p_from: rangeStart,
        p_to: rangeEnd,
        p_hourly: isSingleDay,
        p_brand: brand,
      }),
      admin.rpc('get_visitor_bucket_counts', {
        p_from: prevStart,
        p_to: prevEnd,
        p_hourly: isSingleDay,
        p_brand: brand,
      }),
    ])
    const currentOrders = currentOrdersRaw.map(withEarnedTotal)
    const previousOrders = previousOrdersRaw.map(withEarnedTotal)
    if (currentVisitorTotals.error) throw currentVisitorTotals.error
    if (previousVisitorTotals.error) throw previousVisitorTotals.error
    if (currentVisitorBuckets.error) throw currentVisitorBuckets.error
    if (previousVisitorBuckets.error) throw previousVisitorBuckets.error

    // Only fetched when today's in-progress bucket is being excluded or
    // clipped from the comparison (see excludeTodayFromComparison and
    // viewingToday above) — the one extra round trip a plain sum over
    // previousVisitorCountsByKey can't substitute for, since summing
    // per-day unique-visitor counts would double-count a visitor who
    // showed up on more than one of those days, unlike this RPC's own
    // proper range-wide dedup.
    const comparisonVisitorTotals = excludeTodayFromComparison
      ? await admin.rpc('get_visitor_totals', {
          p_from: prevStart,
          p_to: storeRangeToUtcBounds(prev.from, comparisonPrevEnd).end,
          p_brand: brand,
        })
      : viewingToday
        ? await admin.rpc('get_visitor_totals', {
            p_from: prevStart,
            p_to: nowMinus24hIso,
            p_brand: brand,
          })
        : previousVisitorTotals
    if (comparisonVisitorTotals.error) throw comparisonVisitorTotals.error

    const currentVisitorCountsByKey = new Map(
      currentVisitorBuckets.data.map((r) => [r.bucket_key, r.unique_visitors]),
    )
    const previousVisitorCountsByKey = new Map(
      previousVisitorBuckets.data.map((r) => [r.bucket_key, r.unique_visitors]),
    )

    // Only set when viewing "Today" by the hour — see BucketPoint.isFuture.
    const nowHour =
      isSingleDay && data.to === todayKey ? storeLocalHour() : undefined

    const currentBuckets = bucketPeriod(
      data.from,
      data.to,
      isSingleDay,
      currentOrders,
      currentVisitorCountsByKey,
      data.channel,
      nowHour,
    )
    const previousBuckets = bucketPeriod(
      prev.from,
      prev.to,
      isSingleDay,
      previousOrders,
      previousVisitorCountsByKey,
      data.channel,
    )

    // Drops today's own bucket from the trend entirely when it's still in
    // progress (see excludeTodayFromComparison above) rather than plotting
    // a last point that's an apples-to-oranges comparison no matter how
    // it's labeled — every other bucket is a complete day on both sides
    // and keeps comparing normally.
    const trendBuckets = excludeTodayFromComparison
      ? currentBuckets.slice(0, -1)
      : currentBuckets
    const daily: DailyPoint[] = trendBuckets.map((point, i) => {
      const prevPoint = previousBuckets.at(i)
      return {
        date: point.label,
        orders: point.isFuture ? null : point.orders,
        salesCents: point.isFuture ? null : point.salesCents,
        visitors: point.isFuture ? null : point.visitors,
        isFuture: point.isFuture,
        conversionRate:
          !point.isFuture && point.visitors > 0
            ? (point.storefrontOrders / point.visitors) * 100
            : null,
        aovCents:
          !point.isFuture && point.orders > 0
            ? Math.round(point.salesCents / point.orders)
            : null,
        previousOrders: prevPoint?.orders ?? 0,
        previousSalesCents: prevPoint?.salesCents ?? 0,
        previousVisitors: prevPoint?.visitors ?? 0,
        previousConversionRate:
          prevPoint && prevPoint.visitors > 0
            ? (prevPoint.storefrontOrders / prevPoint.visitors) * 100
            : null,
        previousAovCents:
          prevPoint && prevPoint.orders > 0
            ? Math.round(prevPoint.salesCents / prevPoint.orders)
            : null,
      }
    })

    const matchesChannel = (source: string) =>
      !data.channel || source === data.channel

    let salesCents = 0
    for (const order of currentOrders) {
      if (!VOID_STATUSES.has(order.status) && matchesChannel(order.source)) {
        salesCents += order.total_cents
      }
    }

    // Excludes the previous period's last day once it has no partial-today
    // counterpart to be compared against (multi-day case), or clips
    // yesterday to the same moment as right now (single-day "Today" case)
    // — see excludeTodayFromComparison/viewingToday above — otherwise the
    // top-level "previous" totals below would still carry more than
    // current does, understating the comparison the same way the trend's
    // last point used to.
    const comparisonPreviousOrders = excludeTodayFromComparison
      ? previousOrders.filter((o) => storeLocalDateKey(o.placed_at) !== prev.to)
      : viewingToday
        ? previousOrders.filter((o) => o.placed_at <= nowMinus24hIso)
        : previousOrders

    const previousSalesCents = comparisonPreviousOrders
      .filter((o) => !VOID_STATUSES.has(o.status) && matchesChannel(o.source))
      .reduce((sum, o) => sum + o.total_cents, 0)

    const uniqueVisitors = currentVisitorTotals.data[0]?.unique_visitors ?? 0
    const previousUniqueVisitors =
      comparisonVisitorTotals.data[0]?.unique_visitors ?? 0

    // Excludes cancelled/failed orders — an abandoned online-payment
    // checkout (never actually paid; see api/cron/expire-unpaid-orders.ts)
    // shouldn't count as a real order any more than it should count as a
    // sale.
    const ordersCount = currentOrders.filter(
      (o) => !VOID_STATUSES.has(o.status) && matchesChannel(o.source),
    ).length
    const previousOrdersCount = comparisonPreviousOrders.filter(
      (o) => !VOID_STATUSES.has(o.status) && matchesChannel(o.source),
    ).length

    // Conversion rate is an online-store-only metric: storefront visits
    // vs. storefront purchases. Orders placed on TikTok/Shopee/Lazada never
    // came through a storefront page view, so counting them here would
    // inflate the rate against a denominator that can't see them.
    const storefrontOrdersCount = currentOrders.filter(
      (o) => o.source === 'storefront' && !VOID_STATUSES.has(o.status),
    ).length
    const previousStorefrontOrdersCount = comparisonPreviousOrders.filter(
      (o) => o.source === 'storefront' && !VOID_STATUSES.has(o.status),
    ).length
    const conversionRate =
      uniqueVisitors > 0 ? (storefrontOrdersCount / uniqueVisitors) * 100 : null
    const previousConversionRate =
      previousUniqueVisitors > 0
        ? (previousStorefrontOrdersCount / previousUniqueVisitors) * 100
        : null

    const aovCents =
      ordersCount > 0 ? Math.round(salesCents / ordersCount) : null
    const previousAovCents =
      previousOrdersCount > 0
        ? Math.round(previousSalesCents / previousOrdersCount)
        : null

    // Online Store orders only (never TikTok/Shopee/Lazada, which never
    // offer COD through us) — how a customer paid on our own site,
    // regardless of whatever the page's Channel filter is set to, same
    // "storefront is its own fixed lens" precedent conversionRate already
    // follows above.
    const storefrontOrders = currentOrders.filter(
      (o) => o.source === 'storefront' && !VOID_STATUSES.has(o.status),
    )
    const codOrders = storefrontOrders.filter((o) => o.is_cod)
    const onlineOrders = storefrontOrders.filter((o) => !o.is_cod)
    const paymentMethodSplit = {
      cod: {
        salesCents: codOrders.reduce((sum, o) => sum + o.total_cents, 0),
        orderCount: codOrders.length,
      },
      online: {
        salesCents: onlineOrders.reduce((sum, o) => sum + o.total_cents, 0),
        orderCount: onlineOrders.length,
      },
    }

    return {
      range: { from: data.from, to: data.to },
      sales: { cents: salesCents, previousCents: previousSalesCents },
      orders: { count: ordersCount, previousCount: previousOrdersCount },
      visitors: {
        count: uniqueVisitors,
        previousCount: previousUniqueVisitors,
      },
      conversionRate: {
        rate: conversionRate,
        previousRate: previousConversionRate,
      },
      averageOrderValue: { cents: aovCents, previousCents: previousAovCents },
      paymentMethodSplit,
      daily,
    }
  })

/** "Live now" = a unique visitor who loaded a storefront page within this
 *  window. Storefronts log one page_view per navigation already (recordVisit),
 *  so a shopper reading one product page for a few minutes still counts. */
const LIVE_WINDOW_MS = 5 * 60_000

/**
 * Live "who's on the site right now" count for the admin Home badge, derived
 * from storefront_visits page views instead of a dedicated heartbeat. The old
 * storefront_presence heartbeat (removed in 94f3dcc) cost ~21k Vercel
 * Function Invocations + Supabase writes a day; this adds zero storefront
 * calls — the only cost is this function, polled while an admin has the
 * Home page visible.
 */
export const getLiveViewerCount = createServerFn({ method: 'GET' })
  .validator(z.object({ brand: z.string().optional() }))
  .handler(async ({ data }): Promise<{ count: number }> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const now = Date.now()
    const { data: rows, error } = await admin.rpc('get_visitor_totals', {
      p_from: new Date(now - LIVE_WINDOW_MS).toISOString(),
      p_to: new Date(now).toISOString(),
      p_brand: data.brand ?? null,
    })
    if (error) throw error
    return { count: Number(rows[0]?.unique_visitors ?? 0) }
  })

// Personal/test accounts used for poking around the storefront — never a
// real customer's lifetime value, so always excluded from these figures
// regardless of what they've spent.
const EXCLUDED_CLV_EMAILS = [
  'paoloxcruz02@gmail.com',
  'christianandrecawaling152@gmail.com',
]

export interface CustomerEconomicsResult {
  /** Null once there are no eligible customers to average over. */
  averageLifetimeValueCents: number | null
  /** (customers with 2+ real orders) ÷ (all eligible customers) × 100 — null
   *  once there are no eligible customers. */
  repeatPurchaseRatePct: number | null
  /** (sum of each eligible customer's real order count) ÷ (eligible
   *  customer count) — null once there are no eligible customers. */
  averageOrdersPerCustomer: number | null
  /** How many customers these figures were computed over — shown alongside
   *  them so a tiny sample size is never mistaken for a stable one. */
  customerCount: number
}

/**
 * All-time, per-customer economics: average lifetime spend, repeat purchase
 * rate, and average orders per customer — all three computed from the same
 * eligible customer set (deliberately a plain historical average, not a
 * predictive model; there's no churn-rate/purchase-frequency data to
 * honestly project from) so they never tell subtly inconsistent stories
 * about who counts.
 *
 * Eligible = real spend greater than ₱0 (a $0-lifetime customer — e.g. a
 * guest row the email-capture popup created that never converted — would
 * otherwise drag every average down for no meaningful reason) and not one
 * of the excluded personal/test accounts above.
 *
 * Deliberately NOT date-ranged or channel-filtered, unlike
 * getDashboardAnalytics above — "lifetime" doesn't fit a date window, and a
 * customer's full relationship should count regardless of which channel
 * any one of their orders came through. Brand still applies, since
 * Spades/Ysrael/Aspire 365 customers are meaningfully different pools.
 */
export const getCustomerEconomics = createServerFn({
  method: 'GET',
})
  .validator(z.object({ brand: z.string().optional() }))
  .handler(async ({ data }): Promise<CustomerEconomicsResult> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const { data: excludedCustomers, error: excludedError } = await admin
      .from('customers')
      .select('id')
      .in('email', EXCLUDED_CLV_EMAILS)
    if (excludedError) throw excludedError
    const excludedIds = new Set(excludedCustomers.map((c) => c.id))

    const orders = await fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select('customer_id, total_cents, status')
        .range(offset, offset + 999)
      if (data.brand) query = query.eq('brand', data.brand)
      return query
    })

    const spendByCustomer = new Map<string, number>()
    const orderCountByCustomer = new Map<string, number>()
    for (const order of orders) {
      if (VOID_STATUSES.has(order.status)) continue
      if (excludedIds.has(order.customer_id)) continue
      spendByCustomer.set(
        order.customer_id,
        (spendByCustomer.get(order.customer_id) ?? 0) + order.total_cents,
      )
      orderCountByCustomer.set(
        order.customer_id,
        (orderCountByCustomer.get(order.customer_id) ?? 0) + 1,
      )
    }

    // Only customers who've actually spent something are eligible — see
    // the doc comment above.
    const eligibleCustomerIds = Array.from(spendByCustomer.keys()).filter(
      (id) => (spendByCustomer.get(id) ?? 0) > 0,
    )
    if (eligibleCustomerIds.length === 0) {
      return {
        averageLifetimeValueCents: null,
        repeatPurchaseRatePct: null,
        averageOrdersPerCustomer: null,
        customerCount: 0,
      }
    }

    const totalSpendCents = eligibleCustomerIds.reduce(
      (sum, id) => sum + (spendByCustomer.get(id) ?? 0),
      0,
    )
    const totalOrders = eligibleCustomerIds.reduce(
      (sum, id) => sum + (orderCountByCustomer.get(id) ?? 0),
      0,
    )
    const repeatCustomerCount = eligibleCustomerIds.filter(
      (id) => (orderCountByCustomer.get(id) ?? 0) >= 2,
    ).length

    return {
      averageLifetimeValueCents: Math.round(
        totalSpendCents / eligibleCustomerIds.length,
      ),
      repeatPurchaseRatePct:
        (repeatCustomerCount / eligibleCustomerIds.length) * 100,
      averageOrdersPerCustomer: totalOrders / eligibleCustomerIds.length,
      customerCount: eligibleCustomerIds.length,
    }
  })

export interface WebsiteCustomerTrendResult {
  rows: MonthlyCohortRow[]
}

/**
 * Month-by-month view of website customers (Online Store + admin-created
 * orders), excluding customers imported from Shopify and the personal/test
 * accounts above. Each month is the group of customers whose first website
 * order fell in it, scored on a fixed 30-day window — see
 * computeMonthlyCohorts. Not date-ranged or channel-filtered; brand applies.
 */
export const getWebsiteCustomerTrend = createServerFn({ method: 'GET' })
  .validator(z.object({ brand: z.string().optional() }))
  .handler(async ({ data }): Promise<WebsiteCustomerTrendResult> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const excludedEmails = new Set(EXCLUDED_CLV_EMAILS)
    const orders = await fetchAllRows((offset) => {
      let query = admin
        .from('orders')
        .select(
          'customer_id, total_cents, created_at, customer:customers!inner(email, imported_source, imported_total_spent_cents)',
        )
        .in('source', ['storefront', 'admin'])
        .not('status', 'in', '(cancelled,failed)')
        .gt('total_cents', 0)
        .order('id')
        .range(offset, offset + 999)
      if (data.brand) query = query.eq('brand', data.brand)
      return query
    })

    return {
      rows: computeMonthlyCohorts(
        orders.filter(
          (o) =>
            o.customer.imported_source == null &&
            o.customer.imported_total_spent_cents == null &&
            !excludedEmails.has(o.customer.email.toLowerCase()),
        ),
      ),
    }
  })
