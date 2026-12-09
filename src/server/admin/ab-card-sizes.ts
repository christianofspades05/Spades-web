import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import {
  CARD_SIZES_EXPERIMENT_KEY,
  CARD_SIZES_LAUNCH_MS,
  CARD_SIZES_PLANNED_END_MS,
} from '#/lib/experiments/card-sizes'
import type { AbVariant } from '#/lib/experiments/card-sizes'
import { invalidateExperimentKillSwitch } from '#/server/storefront/experiments'
import { logStaffActivity } from './activity-log'
import type { StaffRole } from '#/types/entities'

const MANAGE_ROLES: StaffRole[] = ['super_admin', 'admin', 'manager']

export interface AbCardSizesRow {
  variant: AbVariant
  visitors: number
  productViewsPerVisitor: number | null
  addToCartRatePct: number | null
  checkoutStarts: number
  checkoutStartRatePct: number | null
  orders: number
  ordersPerVisitorPct: number | null
  aovCents: number | null
  revenueCents: number
  sizeFilterVisitors: number
  sizeChipClicks: number
}

export interface AbCardSizesReport {
  launchIso: string
  plannedEndIso: string
  /** Report window actually used: launch → min(now, planned end) unless
   *  "to now" was asked for. */
  fromIso: string
  toIso: string
  killed: boolean
  killedAt: string | null
  rows: AbCardSizesRow[]
}

function ratio(n: number, d: number): number | null {
  return d > 0 ? n / d : null
}

/** A vs B for the card-sizes test (migration 0151's ab_card_sizes_report). */
export const getAbCardSizesReport = createServerFn({ method: 'GET' })
  .validator(z.object({ throughNow: z.boolean().default(false) }))
  .handler(async ({ data }): Promise<AbCardSizesReport> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const now = Date.now()
    const from = new Date(CARD_SIZES_LAUNCH_MS)
    const to = new Date(
      data.throughNow ? now : Math.min(now, CARD_SIZES_PLANNED_END_MS),
    )

    const [{ data: switchRow, error: switchError }, report] = await Promise.all(
      [
        admin
          .from('storefront_experiments')
          .select('is_killed, updated_at')
          .eq('key', CARD_SIZES_EXPERIMENT_KEY)
          .maybeSingle(),
        to > from
          ? admin.rpc('ab_card_sizes_report', {
              p_start: from.toISOString(),
              p_end: to.toISOString(),
            })
          : Promise.resolve({ data: [], error: null }),
      ],
    )
    if (switchError) throw switchError
    if (report.error) throw report.error

    const byVariant = new Map(report.data.map((r) => [r.variant, r] as const))
    const rows = (['A', 'B'] as const).map((variant): AbCardSizesRow => {
      const r = byVariant.get(variant)
      const visitors = Number(r?.visitors ?? 0)
      const orders = Number(r?.orders ?? 0)
      const revenueCents = Number(r?.revenue_cents ?? 0)
      const checkoutStarts = Number(r?.checkout_visitors ?? 0)
      const pct = (n: number) => {
        const v = ratio(n, visitors)
        return v === null ? null : v * 100
      }
      return {
        variant,
        visitors,
        productViewsPerVisitor: ratio(Number(r?.product_views ?? 0), visitors),
        addToCartRatePct: pct(Number(r?.add_to_cart_visitors ?? 0)),
        checkoutStarts,
        checkoutStartRatePct: pct(checkoutStarts),
        orders,
        ordersPerVisitorPct: pct(orders),
        aovCents: orders > 0 ? Math.round(revenueCents / orders) : null,
        revenueCents,
        sizeFilterVisitors: Number(r?.size_filter_visitors ?? 0),
        sizeChipClicks: Number(r?.size_chip_clicks ?? 0),
      }
    })

    return {
      launchIso: from.toISOString(),
      plannedEndIso: new Date(CARD_SIZES_PLANNED_END_MS).toISOString(),
      fromIso: from.toISOString(),
      toIso: to.toISOString(),
      killed: switchRow?.is_killed ?? false,
      killedAt: switchRow?.is_killed ? switchRow.updated_at : null,
      rows,
    }
  })

/** Kill switch: true = everyone sees A right away (within about a minute,
 *  while cached pages refresh) and nothing more is tagged. */
export const setAbCardSizesKilled = createServerFn({ method: 'POST' })
  .validator(z.object({ killed: z.boolean() }))
  .handler(async ({ data }): Promise<void> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()
    const { error } = await admin
      .from('storefront_experiments')
      .update({
        is_killed: data.killed,
        updated_at: new Date().toISOString(),
        updated_by: staff.id,
      })
      .eq('key', CARD_SIZES_EXPERIMENT_KEY)
    if (error) throw error

    await invalidateExperimentKillSwitch(CARD_SIZES_EXPERIMENT_KEY)
    await logStaffActivity(
      staff,
      data.killed ? 'experiment.kill' : 'experiment.resume',
      'storefront_experiments',
      CARD_SIZES_EXPERIMENT_KEY,
      { killed: data.killed },
    )
  })
