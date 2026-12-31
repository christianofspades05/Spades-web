/**
 * TikTok LIVE seller payroll. Pay is visible to the payroll owner and to
 * staff with can_view_live_payroll; only the owner can change it. All
 * other admins may only choose who did a LIVE that no usual seller covers,
 * such as a custom one (assignLiveSeller).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { LIVE_SESSION_IDS } from '#/lib/analytics/live-sessions'
import type { LiveSessionId } from '#/lib/analytics/live-sessions'
import { requireStaff } from '#/lib/auth/guards'
import { sumPay, usualSeller } from '#/lib/live-pay/compute'
import { monthRange } from '#/lib/payroll/calendar'
import { manilaDate, periodForDate } from '#/lib/payroll/compute'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { logStaffActivity } from './activity-log'
import { loadLiveSlots } from './live-slots'
import type { LiveSlots } from './live-slots'
import { requireLivePayrollViewer, requirePayrollOwner } from './payroll-access'

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const slotKeySchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}:(early|morning|afternoon|evening|late|custom-\d+)$/,
  )

const today = () => manilaDate(new Date().toISOString())

export interface LivePayrollData extends LiveSlots {
  period: { start: string; end: string }
  today: string
  canEdit: boolean
  /** Who usually does each session, as of the end of this cutoff. */
  usualSellers: { session: LiveSessionId; sellerId: string | null }[]
}

export const getLivePayroll = createServerFn({ method: 'GET' })
  .validator(z.object({ date: dateKey.optional() }))
  .handler(async ({ data }): Promise<LivePayrollData> => {
    const staff = await requireLivePayrollViewer()
    const admin = getSupabaseAdminClient()
    const period = periodForDate(data.date ?? today())
    const [slots, { data: rows, error }] = await Promise.all([
      loadLiveSlots(admin, period.start, period.end),
      admin
        .from('live_session_sellers')
        .select('session, effective_from, seller_id')
        .lte('effective_from', period.end),
    ])
    if (error) throw error
    const sessionSellers = rows.map((r) => ({
      session: r.session,
      effectiveFrom: r.effective_from,
      sellerId: r.seller_id,
    }))
    return {
      ...slots,
      period,
      today: today(),
      canEdit: staff.can_manage_payroll,
      usualSellers: LIVE_SESSION_IDS.map((session) => ({
        session,
        sellerId: usualSeller(sessionSellers, session, period.end),
      })),
    }
  })

export interface LivePayCalendar extends LiveSlots {
  month: string
  today: string
}

export const getLivePayCalendar = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      month: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
        .optional(),
    }),
  )
  .handler(async ({ data }): Promise<LivePayCalendar> => {
    await requireLivePayrollViewer()
    const month = data.month ?? today().slice(0, 7)
    const { start, end } = monthRange(month)
    return {
      ...(await loadLiveSlots(getSupabaseAdminClient(), start, end)),
      month,
      today: today(),
    }
  })

export const saveLiveSeller = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      id: z.string().uuid().optional(),
      name: z.string().trim().min(1).max(80),
      isActive: z.boolean(),
    }),
  )
  .handler(async ({ data }) => {
    const staff = await requirePayrollOwner()
    const admin = getSupabaseAdminClient()
    const row = { full_name: data.name, is_active: data.isActive }
    const { data: saved, error } = await (
      data.id
        ? admin.from('live_sellers').update(row).eq('id', data.id)
        : admin.from('live_sellers').insert(row)
    )
      .select('id')
      .single()
    if (error) throw error
    await logStaffActivity(
      staff,
      data.id ? 'live_seller.updated' : 'live_seller.added',
      'live_seller',
      saved.id,
      row,
    )
  })

/** Whether a seller gets the holiday increase. Paid sessions don't change. */
export const setLiveSellerHolidayPay = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string().uuid(), holidayPay: z.boolean() }))
  .handler(async ({ data }) => {
    const staff = await requirePayrollOwner()
    const { error } = await getSupabaseAdminClient()
      .from('live_sellers')
      .update({ holiday_pay: data.holidayPay })
      .eq('id', data.id)
      .select('id')
      .single()
    if (error) throw error
    await logStaffActivity(
      staff,
      'live_seller.holiday_pay_set',
      'live_seller',
      data.id,
      { holiday_pay: data.holidayPay },
    )
  })

/** Adds or changes a LIVE seller holiday. The staff payroll keeps its own list,
 *  and sessions already paid don't change. */
export const saveLiveHoliday = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      id: z.string().uuid().optional(),
      date: dateKey,
      name: z.string().trim().max(200),
      paidIfOff: z.boolean(),
      premiumPercent: z.number().min(0).max(500),
    }),
  )
  .handler(async ({ data }) => {
    const staff = await requirePayrollOwner()
    const admin = getSupabaseAdminClient()
    const row = {
      holiday_date: data.date,
      name: data.name || 'Holiday',
      paid_if_off: data.paidIfOff,
      premium_percent: data.premiumPercent,
    }
    let before = null
    if (data.id) {
      const current = await admin
        .from('live_holidays')
        .select('*')
        .eq('id', data.id)
        .single()
      if (current.error) throw current.error
      before = current.data
    }
    const { data: saved, error } = await (
      data.id
        ? admin.from('live_holidays').update(row).eq('id', data.id)
        : admin.from('live_holidays').insert(row)
    )
      .select('id')
      .single()
    if (error?.code === '23505') {
      throw new Error('That day is already a holiday')
    }
    if (error) throw error
    await logStaffActivity(
      staff,
      data.id ? 'live_holiday.updated' : 'live_holiday.added',
      'live_holiday',
      saved.id,
      { ...row, before },
    )
  })

export const deleteLiveHoliday = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }) => {
    const staff = await requirePayrollOwner()
    const { data: before, error } = await getSupabaseAdminClient()
      .from('live_holidays')
      .delete()
      .eq('id', data.id)
      .select('*')
      .single()
    if (error) throw error
    await logStaffActivity(
      staff,
      'live_holiday.removed',
      'live_holiday',
      data.id,
      { before },
    )
  })

/** Sets who does a session from a date on. A change in a later cutoff stays. */
export const setLiveSessionSeller = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      session: z.enum(LIVE_SESSION_IDS),
      sellerId: z.string().uuid().nullable(),
      from: dateKey,
    }),
  )
  .handler(async ({ data }) => {
    const staff = await requirePayrollOwner()
    const admin = getSupabaseAdminClient()
    const { error } = await admin.from('live_session_sellers').upsert({
      session: data.session,
      effective_from: data.from,
      seller_id: data.sellerId,
    })
    if (error) throw error
    const { error: deleteError } = await admin
      .from('live_session_sellers')
      .delete()
      .eq('session', data.session)
      .gt('effective_from', data.from)
      .lte('effective_from', periodForDate(data.from).end)
    if (deleteError) throw deleteError
    await logStaffActivity(
      staff,
      'live_session_seller.set',
      'live_session_seller',
      null,
      data,
    )
  })

async function loadUnpaidSlot(slotKey: string) {
  const admin = getSupabaseAdminClient()
  const date = slotKey.slice(0, 10)
  const { slots } = await loadLiveSlots(admin, date, date)
  const slot = slots.find((s) => s.key === slotKey)
  if (!slot) throw new Error('That LIVE could not be found. Refresh the page.')
  if (slot.paid) {
    throw new Error(
      'This LIVE is already paid. The owner can undo the payment.',
    )
  }
  return { admin, slot }
}

export const assignLiveSeller = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      slotKey: slotKeySchema,
      sellerId: z.string().uuid().nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const staff = await requireStaff(['super_admin', 'admin'])
    const { admin, slot } = await loadUnpaidSlot(data.slotKey)
    if (!staff.can_manage_payroll && slot.usualSellerId !== null) {
      throw new Error('Only the owner can change the seller of this session.')
    }
    const { error } = await admin.from('live_slot_changes').upsert({
      slot_key: slot.key,
      slot_date: slot.date,
      seller_set: true,
      seller_id: data.sellerId,
      updated_by: staff.id,
      updated_at: new Date().toISOString(),
    })
    if (error) throw error
    await logStaffActivity(staff, 'live_slot.seller_set', 'live_slot', null, {
      slotKey: slot.key,
      from: slot.sellerId,
      to: data.sellerId,
    })
  })

/** Corrects the paid hours of one session; null goes back to the rule. */
export const setLiveSlotHours = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      slotKey: slotKeySchema,
      hours: z.number().min(0).max(24).multipleOf(0.01).nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const staff = await requirePayrollOwner()
    const { admin, slot } = await loadUnpaidSlot(data.slotKey)
    const { error } = await admin.from('live_slot_changes').upsert({
      slot_key: slot.key,
      slot_date: slot.date,
      hours: data.hours,
      updated_by: staff.id,
      updated_at: new Date().toISOString(),
    })
    if (error) throw error
    await logStaffActivity(staff, 'live_slot.hours_set', 'live_slot', null, {
      slotKey: slot.key,
      from: slot.hours,
      to: data.hours,
    })
  })

/** Records that a seller was paid for a cutoff. Moves no money. */
export const markLiveSellerPaid = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      sellerId: z.string().uuid(),
      periodStart: dateKey,
      /** What the owner saw; refused if it changed since. */
      expectedCents: z.number().int().min(0),
    }),
  )
  .handler(async ({ data }) => {
    const staff = await requirePayrollOwner()
    const admin = getSupabaseAdminClient()
    const period = periodForDate(data.periodStart)
    if (period.end >= today()) {
      throw new Error('This cutoff is not over yet.')
    }
    const { slots } = await loadLiveSlots(admin, period.start, period.end)
    const due = slots.filter((s) => s.sellerId === data.sellerId && !s.paid)
    const { payCents } = sumPay(due)
    if (due.length === 0) throw new Error('There is nothing left to pay.')
    if (payCents !== data.expectedCents) {
      throw new Error(
        'The amount just changed (an order was cancelled or a LIVE was edited). Refresh and check it again.',
      )
    }
    // One insert, so it's all or nothing; the primary key refuses a session
    // that was already paid.
    const { error } = await admin.from('live_paid_slots').insert(
      due.map(({ paid: _paid, ...slot }) => ({
        slot_key: slot.key,
        slot_date: slot.date,
        seller_id: data.sellerId,
        pay_cents: slot.payCents,
        slot,
        paid_by: staff.id,
      })),
    )
    if (error) throw error
    await logStaffActivity(
      staff,
      'live_seller.paid',
      'live_seller',
      data.sellerId,
      { ...period, payCents, sessions: due.map((s) => s.key) },
    )
  })

export const undoLiveSellerPaid = createServerFn({ method: 'POST' })
  .validator(z.object({ sellerId: z.string().uuid(), periodStart: dateKey }))
  .handler(async ({ data }) => {
    const staff = await requirePayrollOwner()
    const period = periodForDate(data.periodStart)
    const { data: removed, error } = await getSupabaseAdminClient()
      .from('live_paid_slots')
      .delete()
      .eq('seller_id', data.sellerId)
      .gte('slot_date', period.start)
      .lte('slot_date', period.end)
      .select('slot_key, pay_cents')
    if (error) throw error
    await logStaffActivity(
      staff,
      'live_seller.payment_undone',
      'live_seller',
      data.sellerId,
      { ...period, removed },
    )
  })
