/**
 * Frequent marketplace stock sync, triggered by cron-job.org (NOT
 * vercel.json — this plan caps Vercel Cron at 2 jobs, once a day each; see
 * sync-channels-daily.ts). Same CRON_JOB_ORG_SECRET as
 * sync-channels-pull-orders.ts (see the cron-secret-split note — never
 * CRON_SECRET here).
 *
 * Two modes, meant to be two cron-job.org jobs on the same URL:
 * - default (every minute): pushChangedInventory — pushes only mappings
 *   whose marketplace quantity no longer matches current stock, sold-out
 *   first. This is what gets a sale on one channel onto the others within
 *   about a minute. No marketplace calls at all when nothing changed.
 * - `?mode=full` (every ~15 minutes): pushInventoryForAllProducts — re-pushes
 *   every mapping, including ones in error (their retry/backoff), and
 *   corrects anything changed directly on a marketplace's own dashboard.
 *
 * Runs are idempotent (each push sets an absolute quantity), so an
 * occasional overlap between runs is harmless.
 *
 * Server-only code is imported dynamically inside the handler for the same
 * reason as sync-channels-pull-orders.ts.
 */
import { createFileRoute } from '@tanstack/react-router'
import type { MarketplaceName } from '#/types/entities'
import type { SyncableMarketplace } from '#/server/integrations/marketplaces/types'

function isAuthorized(request: Request): boolean {
  const expected = process.env.CRON_JOB_ORG_SECRET
  if (!expected) {
    console.error(
      'CRON_JOB_ORG_SECRET is not set — rejecting all cron requests.',
    )
    return false
  }
  return request.headers.get('authorization') === `Bearer ${expected}`
}

function isSyncable(
  marketplace: MarketplaceName,
): marketplace is SyncableMarketplace {
  return marketplace !== 'other'
}

export const Route = createFileRoute('/api/cron/sync-inventory')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isAuthorized(request)) {
          return new Response('Unauthorized', { status: 401 })
        }
        const full = new URL(request.url).searchParams.get('mode') === 'full'

        const { getSupabaseAdminClient } = await import('#/lib/supabase/admin')
        const { pushChangedInventory, pushInventoryForAllProducts } =
          await import('#/server/integrations/marketplaces/sync-engine')

        const admin = getSupabaseAdminClient()
        const { data: connections, error } = await admin
          .from('marketplace_connections')
          .select('marketplace, inventory_sync_enabled')
          .eq('status', 'active')
        if (error) throw error

        const entries = await Promise.all(
          connections
            .filter(
              (
                c,
              ): c is {
                marketplace: SyncableMarketplace
                inventory_sync_enabled: boolean
              } => isSyncable(c.marketplace) && c.inventory_sync_enabled,
            )
            .map(async ({ marketplace }) => {
              try {
                const result = full
                  ? await pushInventoryForAllProducts(marketplace)
                  : await pushChangedInventory(marketplace)
                return [marketplace, result] as const
              } catch (err) {
                return [
                  marketplace,
                  { error: err instanceof Error ? err.message : String(err) },
                ] as const
              }
            }),
        )

        return Response.json({
          mode: full ? 'full' : 'changed',
          results: Object.fromEntries(entries),
        })
      },
    },
  },
})
