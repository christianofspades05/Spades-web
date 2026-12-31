/** Powers src/routes/admin/analytics/tiktok-live/index.tsx. */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { liveOrderSales } from '#/lib/analytics/tiktok-live-sales'
import type { LiveSales } from '#/lib/analytics/tiktok-live-sales'
import { requireStaff } from '#/lib/auth/guards'
import { addDays } from '#/lib/payroll/compute'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { storeRangeToUtcBounds } from '#/lib/utils/date-range'
import { fetchAllRows } from '#/lib/utils/paginate'
import { logStaffActivity } from './activity-log'
import { loadLiveSlots } from './live-slots'
import type { LiveSeller } from './live-slots'
import { canViewLivePayroll } from './payroll-access'
import { syncTikTokLives } from './tiktok-live-sync'
import type { TikTokLiveSyncResult } from './tiktok-live-sync'
import type {
  TikTokLiveMinute,
  TikTokLiveProduct,
} from '#/server/integrations/marketplaces/tiktok-shop/live-analytics'

export interface TikTokLiveSummary {
  id: string
  username: string
  title: string
  startedAt: string
  endedAt: string | null
  tiktokCents: number
  /** null when the LIVE is too old for its orders to be traced. */
  sales: Omit<LiveSales, 'tiktokCents'> | null
  viewers: number
  avgViewSeconds: number
  comments: number
  newFollowers: number
  hasDetails: boolean
  /** The session's seller; null for other accounts' LIVEs. */
  seller: { slotKey: string; id: string | null; canChange: boolean } | null
}

export interface TikTokLivesPage {
  lives: TikTokLiveSummary[]
  updatedAt: string | null
  sellers: LiveSeller[]
  /** Shows the Payroll and Pay calendar tabs. */
  showPayTabs: boolean
}

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const getTikTokLives = createServerFn({ method: 'GET' })
  .validator(z.object({ from: dateKey, to: dateKey }))
  .handler(async ({ data }): Promise<TikTokLivesPage> => {
    const staff = await requireStaff()
    const admin = getSupabaseAdminClient()
    const { start, end } = storeRangeToUtcBounds(data.from, data.to)
    // A LIVE can run past midnight, and its last orders land after that.
    const ordersEnd = new Date(Date.parse(end) + 2 * 86_400_000).toISOString()

    const [rows, latest, orderTotals, slots] = await Promise.all([
      fetchAllRows((offset) =>
        admin
          .from('tiktok_lives')
          .select(
            'live_id, username, title, started_at, ended_at, gmv_cents, viewers, avg_view_seconds, comments, new_followers, details_synced_at',
          )
          .gte('started_at', start)
          .lte('started_at', end)
          .order('started_at', { ascending: false })
          .order('live_id')
          .range(offset, offset + 999),
      ),
      admin
        .from('tiktok_lives')
        .select('synced_at')
        .order('synced_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      fetchAllRows((offset) =>
        admin
          .rpc('tiktok_live_order_totals', {
            p_start: start,
            p_end: ordersEnd,
          })
          .order('live_id')
          .range(offset, offset + 999),
      ),
      // A LIVE after midnight belongs to the day before.
      loadLiveSlots(admin, addDays(data.from, -1), data.to, {
        withSales: false,
      }),
    ])
    if (latest.error) throw latest.error
    const totals = new Map(orderTotals.map((t) => [t.live_id, t]))
    const isPayrollOwner = staff.can_manage_payroll
    const canAssign = ['super_admin', 'admin'].includes(staff.role)
    const sellerByLive = new Map(
      slots.slots.flatMap((s) =>
        s.liveIds.map((id) => [
          id,
          {
            slotKey: s.key,
            id: s.sellerId,
            canChange:
              canAssign &&
              !s.paid &&
              (isPayrollOwner || s.usualSellerId === null),
          },
        ]),
      ),
    )

    return {
      updatedAt: latest.data?.synced_at ?? null,
      sellers: slots.sellers,
      showPayTabs: canViewLivePayroll(staff),
      lives: rows.map((r) => ({
        id: r.live_id,
        username: r.username,
        title: r.title,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        tiktokCents: r.gmv_cents,
        sales: liveOrderSales(r.started_at, r.gmv_cents, totals.get(r.live_id)),
        viewers: r.viewers,
        avgViewSeconds: r.avg_view_seconds,
        comments: r.comments,
        newFollowers: r.new_followers,
        hasDetails: r.details_synced_at !== null,
        seller: sellerByLive.get(r.live_id) ?? null,
      })),
    }
  })

export const getTikTokLiveDetail = createServerFn({ method: 'GET' })
  .validator(z.object({ id: z.string().regex(/^\d+$/) }))
  .handler(
    async ({
      data,
    }): Promise<{
      products: TikTokLiveProduct[]
      timeline: TikTokLiveMinute[]
    }> => {
      await requireStaff()
      const { data: live, error } = await getSupabaseAdminClient()
        .from('tiktok_lives')
        .select('products, timeline')
        .eq('live_id', data.id)
        .single()
      if (error) throw error
      return { products: live.products ?? [], timeline: live.timeline ?? [] }
    },
  )

export const updateTikTokLives = createServerFn({ method: 'POST' }).handler(
  async (): Promise<TikTokLiveSyncResult | null> => {
    const staff = await requireStaff(['super_admin', 'admin'])
    const admin = getSupabaseAdminClient()
    const result = await syncTikTokLives(admin, { detailLimit: 100 })
    if (result) {
      await logStaffActivity(
        staff,
        'tiktok_lives.synced',
        'tiktok_lives',
        null,
        { ...result },
      )
    }
    return result
  },
)
