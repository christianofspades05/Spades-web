/** Loads LIVE sessions with their seller and pay. Server-only helper for
 *  tiktok-lives.ts and live-payroll.ts; callers check access. */
import {
  OWN_TIKTOK_ACCOUNT,
  addDayOffHolidays,
  applyPaid,
  buildSlots,
} from '#/lib/live-pay/compute'
import type { LiveHoliday, LiveSlot } from '#/lib/live-pay/compute'
import { liveOrderSales } from '#/lib/analytics/tiktok-live-sales'
import { addDays, manilaDate } from '#/lib/payroll/compute'
import type { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { storeRangeToUtcBounds } from '#/lib/utils/date-range'
import { fetchAllRows } from '#/lib/utils/paginate'

type Admin = ReturnType<typeof getSupabaseAdminClient>

export interface LiveSeller {
  id: string
  name: string
  isActive: boolean
  /** False = normal pay on holidays. */
  holidayPay: boolean
}

export interface SavedLiveHoliday extends LiveHoliday {
  id: string
}

export interface LiveSlots {
  /** Sessions of our own account dated within the range, oldest first. */
  slots: (LiveSlot & { paid: boolean })[]
  /** Every holiday in the range, also on days with no LIVE. */
  publicHolidays: SavedLiveHoliday[]
  sellers: LiveSeller[]
}

export async function loadLiveSellers(admin: Admin): Promise<LiveSeller[]> {
  const { data, error } = await admin
    .from('live_sellers')
    .select('id, full_name, is_active, holiday_pay')
    .order('full_name')
  if (error) throw error
  return data.map((s) => ({
    id: s.id,
    name: s.full_name,
    isActive: s.is_active,
    holidayPay: s.holiday_pay,
  }))
}

/** The LIVE sellers' own holidays; the staff payroll has a separate list. */
async function loadHolidays(
  admin: Admin,
  from: string,
  to: string,
): Promise<SavedLiveHoliday[]> {
  const { data, error } = await admin
    .from('live_holidays')
    .select('id, holiday_date, name, paid_if_off, premium_percent')
    .gte('holiday_date', from)
    .lte('holiday_date', to)
    .order('holiday_date')
  if (error) throw error
  return data.map((h) => ({
    id: h.id,
    date: h.holiday_date,
    name: h.name,
    premiumPercent: Number(h.premium_percent),
    paidIfOff: h.paid_if_off,
  }))
}

/** `from` and `to` are session dates (YYYY-MM-DD), both included. Without
 *  sales, bonuses are left out: only for pages that need just the sellers. */
export async function loadLiveSlots(
  admin: Admin,
  from: string,
  to: string,
  { withSales = true } = {},
): Promise<LiveSlots> {
  // The late session belongs to the day before when it restarts after
  // midnight, so read a day past the end; the extra slots are dropped below.
  const { start, end } = storeRangeToUtcBounds(from, addDays(to, 1))
  const ordersEnd = new Date(Date.parse(end) + 86_400_000).toISOString()

  const [lives, totals, sessionSellers, changes, paid, sellers, holidays] =
    await Promise.all([
      fetchAllRows((offset) =>
        admin
          .from('tiktok_lives')
          .select('live_id, started_at, ended_at, gmv_cents')
          .eq('username', OWN_TIKTOK_ACCOUNT)
          .gte('started_at', start)
          .lte('started_at', end)
          .order('started_at')
          .order('live_id')
          .range(offset, offset + 999),
      ),
      withSales
        ? fetchAllRows((offset) =>
            admin
              .rpc('tiktok_live_order_totals', {
                p_start: start,
                p_end: ordersEnd,
              })
              .order('live_id')
              .range(offset, offset + 999),
          )
        : [],
      admin
        .from('live_session_sellers')
        .select('session, effective_from, seller_id')
        .lte('effective_from', to),
      fetchAllRows((offset) =>
        admin
          .from('live_slot_changes')
          .select('slot_key, seller_set, seller_id, hours')
          .gte('slot_date', from)
          .lte('slot_date', to)
          .order('slot_key')
          .range(offset, offset + 999),
      ),
      fetchAllRows((offset) =>
        admin
          .from('live_paid_slots')
          .select('slot')
          .gte('slot_date', from)
          .lte('slot_date', to)
          .order('slot_key')
          .range(offset, offset + 999),
      ),
      loadLiveSellers(admin),
      loadHolidays(admin, from, to),
    ])
  if (sessionSellers.error) throw sessionSellers.error

  const totalsById = new Map(totals.map((t) => [t.live_id, t]))
  const usualSellers = sessionSellers.data.map((s) => ({
    session: s.session,
    effectiveFrom: s.effective_from,
    sellerId: s.seller_id,
  }))
  const slots = buildSlots(
    lives.map((l) => ({
      id: l.live_id,
      startedAt: l.started_at,
      endedAt: l.ended_at,
      realCents:
        liveOrderSales(l.started_at, l.gmv_cents, totalsById.get(l.live_id))
          ?.realCents ?? null,
    })),
    usualSellers,
    changes.map((c) => ({
      slotKey: c.slot_key,
      sellerSet: c.seller_set,
      sellerId: c.seller_id,
      hours: c.hours === null ? null : Number(c.hours),
    })),
    {
      holidays,
      excludedSellerIds: sellers.filter((s) => !s.holidayPay).map((s) => s.id),
    },
  ).filter((s) => s.date >= from && s.date <= to)

  const paidSlots = paid.map((p) => p.slot)
  const paidKeys = new Set(paidSlots.map((s) => s.key))
  return {
    sellers,
    publicHolidays: holidays,
    slots: addDayOffHolidays(
      applyPaid(slots, paidSlots),
      usualSellers,
      sellers.filter((s) => s.isActive && s.holidayPay).map((s) => s.id),
      holidays,
      manilaDate(new Date().toISOString()),
    ).map((s) => ({
      ...s,
      paid: paidKeys.has(s.key),
    })),
  }
}
