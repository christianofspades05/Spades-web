/**
 * Daily channel sync: pulls new/updated orders from every connected
 * marketplace, then re-pushes current stock and price for every linked
 * product. Combined into one cron job because the Vercel plan this project
 * runs on caps projects at 2 cron jobs, each at most once a day (see the
 * other existing cron, review-requests.ts) — a separate 30-minute order-pull
 * job isn't allowed, so this trades sync latency for staying on that plan.
 * This is also the only thing that catches a *scheduled* (starts_at/ends_at)
 * discount transition with no admin click at that exact moment — see
 * sync-engine.ts's pushPriceForAllProducts — so a purely time-scheduled sale
 * can take up to ~24h to reflect on a marketplace; an admin manually
 * creating/editing/toggling one syncs immediately instead (discounts.ts).
 *
 * The lookback window is wider than the 24h interval so a single missed/
 * failed run doesn't lose orders; pulling the same order twice is a no-op
 * (see sync-engine.ts's dedupe on orders.external_order_id). Inventory
 * reconciliation is push-only (no "read platform inventory" method exists
 * on the adapter interface) — see sync-engine.ts's pushInventoryForVariant
 * comment on the accepted last-write-wins limitation. reconcilePlatformFees
 * re-checks every recent order's fee/payout breakdown too, since a
 * platform's own payout calculation can add fee lines well after an
 * order's first import (see that function's own doc comment).
 *
 * getSupabaseAdminClient/sync-engine are imported dynamically inside the
 * handler, not at the top level, for the same reason as
 * src/routes/api/cron/review-requests.ts: routeTree.gen.ts eagerly imports
 * every route file, and a `server.handlers` route doesn't get server-only
 * code split out of the client bundle automatically.
 */
import { createFileRoute } from '@tanstack/react-router'

const LOOKBACK_HOURS = 26

function isAuthorized(request: Request): boolean {
  const expected = process.env.CRON_SECRET
  if (!expected) {
    console.error('CRON_SECRET is not set — rejecting all cron requests.')
    return false
  }
  return request.headers.get('authorization') === `Bearer ${expected}`
}

export const Route = createFileRoute('/api/cron/sync-channels-daily')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isAuthorized(request)) {
          return new Response('Unauthorized', { status: 401 })
        }

        const { getSupabaseAdminClient } = await import('#/lib/supabase/admin')
        const {
          pullOrdersForMarketplace,
          pullReturnsForMarketplace,
          pushInventoryForAllProducts,
          pushPriceForAllProducts,
          reconcileNonTerminalOrders,
          reconcilePlatformFees,
        } = await import('#/server/integrations/marketplaces/sync-engine')

        const admin = getSupabaseAdminClient()
        const { data: connections, error } = await admin
          .from('marketplace_connections')
          .select('marketplace')
          .eq('status', 'active')
        if (error) throw error

        // TikTok LIVE figures (Analytics → TikTok LIVE). First, because the
        // order work below can use up the whole time limit; the cap keeps
        // this to well under a minute.
        let tiktokLives: unknown
        try {
          const { syncTikTokLives } =
            await import('#/server/admin/tiktok-live-sync')
          tiktokLives = await syncTikTokLives(admin, { detailLimit: 40 })
        } catch (err) {
          tiktokLives = {
            error: err instanceof Error ? err.message : String(err),
          }
        }

        const since = new Date(Date.now() - LOOKBACK_HOURS * 60 * 60 * 1000)
        const pullResults: Record<string, unknown> = {}
        const returnResults: Record<string, unknown> = {}
        const reconcileResults: Record<string, unknown> = {}
        const priceResults: Record<string, unknown> = {}
        const staleOrderResults: Record<string, unknown> = {}
        const feeReconcileResults: Record<string, unknown> = {}

        for (const connection of connections) {
          if (connection.marketplace === 'other') continue
          try {
            pullResults[connection.marketplace] =
              await pullOrdersForMarketplace(connection.marketplace, since)
          } catch (err) {
            pullResults[connection.marketplace] = {
              error: err instanceof Error ? err.message : String(err),
            }
          }
          try {
            returnResults[connection.marketplace] =
              await pullReturnsForMarketplace(connection.marketplace, since)
          } catch (err) {
            returnResults[connection.marketplace] = {
              error: err instanceof Error ? err.message : String(err),
            }
          }
          try {
            reconcileResults[connection.marketplace] =
              await pushInventoryForAllProducts(connection.marketplace)
          } catch (err) {
            reconcileResults[connection.marketplace] = {
              error: err instanceof Error ? err.message : String(err),
            }
          }
          try {
            priceResults[connection.marketplace] =
              await pushPriceForAllProducts(connection.marketplace)
          } catch (err) {
            priceResults[connection.marketplace] = {
              error: err instanceof Error ? err.message : String(err),
            }
          }
          try {
            staleOrderResults[connection.marketplace] =
              await reconcileNonTerminalOrders(connection.marketplace)
          } catch (err) {
            staleOrderResults[connection.marketplace] = {
              error: err instanceof Error ? err.message : String(err),
            }
          }
          try {
            feeReconcileResults[connection.marketplace] =
              await reconcilePlatformFees(connection.marketplace)
          } catch (err) {
            feeReconcileResults[connection.marketplace] = {
              error: err instanceof Error ? err.message : String(err),
            }
          }
        }

        // Unboxing videos past their 30 days (Returns Management). Rides on
        // this cron because the plan allows only two.
        let returnVideoCleanup: unknown
        try {
          const { deleteExpiredReturnedParcelVideos } =
            await import('#/server/admin/returned-parcel-videos')
          returnVideoCleanup = await deleteExpiredReturnedParcelVideos(admin)
        } catch (err) {
          returnVideoCleanup = {
            error: err instanceof Error ? err.message : String(err),
          }
        }

        return Response.json({
          since: since.toISOString(),
          tiktokLives,
          returnVideoCleanup,
          pullResults,
          returnResults,
          reconcileResults,
          priceResults,
          staleOrderResults,
          feeReconcileResults,
        })
      },
    },
  },
})
