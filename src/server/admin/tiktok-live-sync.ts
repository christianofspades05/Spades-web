/**
 * Copies TikTok LIVE figures into tiktok_lives. Called by the daily channels
 * cron and by the "Update now" button on Analytics → TikTok LIVE.
 *
 * Every run re-lists the whole period TikTok still offers (a handful of
 * calls), so a missed day fixes itself. The slow part, each LIVE's products
 * and minute-by-minute data, is only fetched for LIVEs that don't have it
 * yet or are recent enough to still be changing, up to `detailLimit` a run.
 */
import type { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { daysAgo } from '#/lib/utils/date-range'
import { chunkArray, fetchAllRows } from '#/lib/utils/paginate'
import { ensureFreshConnection } from '#/server/integrations/marketplaces/sync-engine'
import {
  getTikTokLiveDetails,
  getTikTokLives,
  toLiveRow,
} from '#/server/integrations/marketplaces/tiktok-shop/live-analytics'

/** TikTok refuses dates past ~180 days; stay clear of the edge. */
const LOOKBACK_DAYS = 175
const WINDOW_DAYS = 35
const STILL_CHANGING_MS = 3 * 24 * 60 * 60 * 1000
const CONCURRENCY = 4

export interface TikTokLiveSyncResult {
  lives: number
  detailsLoaded: number
  detailsFailed: number
  /** LIVEs whose details are still to load on a later run. */
  detailsRemaining: number
}

export async function syncTikTokLives(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  options: { detailLimit: number },
): Promise<TikTokLiveSyncResult | null> {
  const { data: saved, error } = await admin
    .from('marketplace_connections')
    .select('*')
    .eq('marketplace', 'tiktok_shop')
    .eq('status', 'active')
    .maybeSingle()
  if (error) throw error
  if (!saved) return null
  const connection = await ensureFreshConnection(saved)

  // Keyed by id: one upsert can't contain the same row twice, and a LIVE
  // that runs past midnight can be listed in two windows.
  const rows = new Map<string, ReturnType<typeof toLiveRow>>()
  for (let from = LOOKBACK_DAYS; from > 0; from -= WINDOW_DAYS) {
    const lives = await getTikTokLives(connection, {
      from: daysAgo(from),
      before: daysAgo(Math.max(from - WINDOW_DAYS, 0)),
    })
    for (const live of lives) rows.set(live.id, toLiveRow(live))
  }

  const syncedAt = new Date().toISOString()
  for (const chunk of chunkArray([...rows.values()], 200)) {
    const { error: upsertError } = await admin
      .from('tiktok_lives')
      .upsert(chunk.map((row) => ({ ...row, synced_at: syncedAt })))
    if (upsertError) throw upsertError
  }

  const loaded = await fetchAllRows((offset) =>
    admin
      .from('tiktok_lives')
      .select('live_id')
      .not('details_synced_at', 'is', null)
      .order('live_id')
      .range(offset, offset + 999),
  )
  const hasDetails = new Set(loaded.map((l) => l.live_id))
  const changingSince = Date.now() - STILL_CHANGING_MS
  const due = [...rows.values()]
    .filter(
      (l) =>
        l.gmv_cents > 0 &&
        (!hasDetails.has(l.live_id) ||
          Date.parse(l.started_at) > changingSince),
    )
    .sort((a, b) => b.started_at.localeCompare(a.started_at))

  let detailsLoaded = 0
  let detailsFailed = 0
  for (const batch of chunkArray(
    due.slice(0, options.detailLimit),
    CONCURRENCY,
  )) {
    await Promise.all(
      batch.map(async (live) => {
        try {
          const { products, timeline } = await getTikTokLiveDetails(
            connection,
            {
              liveId: live.live_id,
              startedAt: live.started_at,
              endedAt: live.ended_at,
            },
          )
          const { error: updateError } = await admin
            .from('tiktok_lives')
            .update({
              products,
              timeline,
              details_synced_at: new Date().toISOString(),
            })
            .eq('live_id', live.live_id)
          if (updateError) throw updateError
          detailsLoaded++
        } catch (err) {
          detailsFailed++
          console.error(`TikTok LIVE ${live.live_id} details failed:`, err)
        }
      }),
    )
  }

  return {
    lives: rows.size,
    detailsLoaded,
    detailsFailed,
    detailsRemaining: Math.max(due.length - options.detailLimit, 0),
  }
}
