/**
 * TikTok LIVE sales and audience numbers (Shop Analytics API). Read-only.
 * All three endpoints are confirmed live against the real shop (2026-12-30):
 *   GET /analytics/202509/shop_lives/performance
 *   GET /analytics/202510/shop_lives/{id}/performance_per_minutes
 *   GET /analytics/202512/shop/{id}/products_performance
 * Data runs up to yesterday, and dates older than ~180 days are refused.
 * The per-minute endpoint refuses other accounts' LIVEs with no sales.
 */
import { callTikTokApi } from './client'
import type { MarketplaceConnection } from '#/types/entities'

interface Money {
  amount?: string
  currency?: string
}

export interface TikTokLiveSessionRow {
  id: string
  title?: string
  username?: string
  start_time: string
  end_time?: string
  sales_performance?: {
    gmv?: Money
    sku_orders?: number
    items_sold?: number
    customers?: number
  }
  interaction_performance?: {
    viewers?: number
    views?: number
    avg_viewing_duration?: string
    likes?: number
    comments?: number
    shares?: number
    new_followers?: number
    product_impressions?: number
    product_clicks?: number
  }
}

export interface TikTokLiveMinuteRow {
  start_time: number
  sales?: { gmv?: Money; sku_orders?: number }
  traffic?: { viewers?: number }
  interactions?: { comments?: number }
}

export interface TikTokLiveProductRow {
  id: string
  name?: string
  sales?: { direct_gmv?: Money; items_sold?: number; sku_orders?: number }
  traffic?: {
    /** TikTok's own spelling. */
    produt_clicks?: number
    product_clicks?: number
    add_to_cart_count?: number
  }
}

export interface TikTokLiveMinute {
  /** Minutes since the LIVE started. */
  minute: number
  gmvCents: number
  orders: number
  viewers: number
  comments: number
}

export interface TikTokLiveProduct {
  id: string
  name: string
  gmvCents: number
  itemsSold: number
  orders: number
  clicks: number
  addToCarts: number
}

function toCents(money: Money | undefined): number {
  if (!money?.amount) return 0
  if (money.currency && money.currency !== 'PHP') {
    throw new Error(`Expected PHP from TikTok, got ${money.currency}.`)
  }
  return Math.round(Number(money.amount) * 100)
}

export function toLiveRow(live: TikTokLiveSessionRow) {
  const sales = live.sales_performance
  const audience = live.interaction_performance
  return {
    live_id: live.id,
    username: live.username ?? '',
    title: live.title ?? '',
    started_at: new Date(Number(live.start_time) * 1000).toISOString(),
    ended_at: Number(live.end_time)
      ? new Date(Number(live.end_time) * 1000).toISOString()
      : null,
    gmv_cents: toCents(sales?.gmv),
    orders: sales?.sku_orders ?? 0,
    items_sold: sales?.items_sold ?? 0,
    customers: sales?.customers ?? 0,
    viewers: audience?.viewers ?? 0,
    views: audience?.views ?? 0,
    avg_view_seconds: Math.round(Number(audience?.avg_viewing_duration ?? 0)),
    likes: audience?.likes ?? 0,
    comments: audience?.comments ?? 0,
    shares: audience?.shares ?? 0,
    new_followers: audience?.new_followers ?? 0,
    product_impressions: audience?.product_impressions ?? 0,
    product_clicks: audience?.product_clicks ?? 0,
  }
}

/** TikTok keeps returning minutes for hours after a LIVE ends; those are dropped. */
export function toTimeline(
  rows: TikTokLiveMinuteRow[],
  startedAt: string,
  endedAt: string | null,
): TikTokLiveMinute[] {
  const start = Date.parse(startedAt) / 1000
  const end = endedAt ? Date.parse(endedAt) / 1000 : Infinity
  return rows
    .filter((r) => r.start_time < end)
    .map((r) => ({
      minute: Math.max(0, Math.round((r.start_time - start) / 60)),
      gmvCents: toCents(r.sales?.gmv),
      orders: r.sales?.sku_orders ?? 0,
      viewers: r.traffic?.viewers ?? 0,
      comments: r.interactions?.comments ?? 0,
    }))
    .sort((a, b) => a.minute - b.minute)
}

/** Only products someone clicked or bought: a LIVE can list 100+. */
export function toLiveProducts(
  rows: TikTokLiveProductRow[],
): TikTokLiveProduct[] {
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name ?? '',
      gmvCents: toCents(r.sales?.direct_gmv),
      itemsSold: r.sales?.items_sold ?? 0,
      orders: r.sales?.sku_orders ?? 0,
      clicks: r.traffic?.product_clicks ?? r.traffic?.produt_clicks ?? 0,
      addToCarts: r.traffic?.add_to_cart_count ?? 0,
    }))
    .filter((p) => p.gmvCents > 0 || p.itemsSold > 0 || p.clicks > 0)
    .sort((a, b) => b.gmvCents - a.gmvCents || b.clicks - a.clicks)
}

function get<T>(
  connection: MarketplaceConnection,
  path: string,
  query: Record<string, string>,
): Promise<T> {
  if (!connection.access_token_encrypted) {
    throw new Error('TikTok Shop connection has no access token.')
  }
  return callTikTokApi<T>({
    method: 'GET',
    path,
    accessToken: connection.access_token_encrypted,
    shopCipher: connection.shop_cipher ?? undefined,
    query,
  })
}

/** `from` inclusive, `before` exclusive, both YYYY-MM-DD in shop time. */
export async function getTikTokLives(
  connection: MarketplaceConnection,
  range: { from: string; before: string },
): Promise<TikTokLiveSessionRow[]> {
  const lives: TikTokLiveSessionRow[] = []
  let pageToken: string | undefined
  do {
    const page = await get<{
      live_stream_sessions?: TikTokLiveSessionRow[]
      next_page_token?: string
    }>(connection, '/analytics/202509/shop_lives/performance', {
      start_date_ge: range.from,
      end_date_lt: range.before,
      page_size: '100',
      sort_field: 'gmv',
      sort_order: 'DESC',
      ...(pageToken ? { page_token: pageToken } : {}),
    })
    lives.push(...(page.live_stream_sessions ?? []))
    pageToken = page.next_page_token || undefined
  } while (pageToken)
  return lives
}

export async function getTikTokLiveDetails(
  connection: MarketplaceConnection,
  live: { liveId: string; startedAt: string; endedAt: string | null },
): Promise<{ timeline: TikTokLiveMinute[]; products: TikTokLiveProduct[] }> {
  const minutes: TikTokLiveMinuteRow[] = []
  const end = live.endedAt ? Date.parse(live.endedAt) / 1000 : Infinity
  let pageToken: string | undefined
  do {
    const page = await get<{
      performance?: { intervals?: TikTokLiveMinuteRow[] }
      next_page_token?: string
    }>(
      connection,
      `/analytics/202510/shop_lives/${live.liveId}/performance_per_minutes`,
      { page_size: '100', ...(pageToken ? { page_token: pageToken } : {}) },
    )
    const intervals = page.performance?.intervals ?? []
    minutes.push(...intervals)
    // Oldest first, so once past the end of the LIVE the rest is unneeded.
    const last = intervals.at(-1)
    pageToken =
      last && last.start_time < end
        ? page.next_page_token || undefined
        : undefined
  } while (pageToken)

  const { products } = await get<{ products?: TikTokLiveProductRow[] }>(
    connection,
    `/analytics/202512/shop/${live.liveId}/products_performance`,
    {},
  )
  return {
    timeline: toTimeline(minutes, live.startedAt, live.endedAt),
    products: toLiveProducts(products ?? []),
  }
}
