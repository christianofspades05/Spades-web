/**
 * LIVE seller pay. The pay unit is a slot, one session on one day, not one
 * LIVE: when a LIVE drops and restarts TikTok lists two, and the seller must
 * not be paid twice.
 *
 * Rules, set by the owner on 2026-12-30:
 * - ₱175 an hour for the session's scheduled hours (4 hours = ₱700).
 * - Up to 10 minutes late loses those exact minutes. From 11 minutes late one
 *   hour comes off. Each further hour late works the same way: 1h 8m late
 *   loses 1h 8m, and 1h 11m late loses 2 hours. Sessions before
 *   SHORT_LATE_DEDUCTED_SINCE follow the first rule: up to 10 minutes late is
 *   full pay.
 * - Real sales of ₱30k earn ₱300, and ₱40k earn ₱500 more (₱800 in all).
 *   Sessions before HIGHER_BONUS_SINCE needed ₱20k and ₱30k.
 *   Real sales are TikTok's own figure for the LIVE less cancelled orders.
 *   Only orders cancelled within SALES_FINAL_DAYS of the LIVE are left out;
 *   failed deliveries and returns don't lower them.
 * - LIVE sellers have their own holidays (live_holidays), apart from the staff
 *   payroll's. A holiday raises the hourly pay by its percentage, not the
 *   sales bonus. On holidays marked as paid when off, a usual seller earns at
 *   least DAY_OFF_HOLIDAY_CENTS that day.
 * - A LIVE that fits no session is paid for its length, to the nearest half
 *   hour, and staff choose who did it.
 */
import {
  LIVE_SESSIONS,
  formatHour,
  placeLive,
} from '#/lib/analytics/live-sessions'
import type { LiveSessionId } from '#/lib/analytics/live-sessions'

/** Only our own account's LIVEs are paid; affiliates' LIVEs are listed too. */
export const OWN_TIKTOK_ACCOUNT = 'spades_officialbrand'
export const HOURLY_RATE_CENTS = 17_500
/** One 4-hour session: what a regular holiday pays without going LIVE. */
export const DAY_OFF_HOLIDAY_CENTS = 4 * HOURLY_RATE_CENTS
export const LATE_GRACE_MINUTES = 10
export const SHORT_LATE_DEDUCTED_SINCE = '2026-12-16'
export const HIGHER_BONUS_SINCE = '2026-12-16'

/** Bonuses add up: reaching the second one earns both. */
export function salesBonuses(date: string) {
  return date >= HIGHER_BONUS_SINCE
    ? [
        { fromCents: 3_000_000, bonusCents: 30_000 },
        { fromCents: 4_000_000, bonusCents: 50_000 },
      ]
    : [
        { fromCents: 2_000_000, bonusCents: 30_000 },
        { fromCents: 3_000_000, bonusCents: 50_000 },
      ]
}
/** Days after a LIVE ends that its real sales can still go down. The same
 *  number is in the tiktok_live_order_totals SQL function. */
export const SALES_FINAL_DAYS = 3
/** On air for less than this in total isn't a session (a false start). */
const MIN_AIR_MINUTES = 30

export interface PayLive {
  id: string
  startedAt: string
  endedAt: string | null
  /** Sales after cancelled orders; null when they can't be traced. */
  realCents: number | null
}

export interface SessionSeller {
  session: string
  effectiveFrom: string
  sellerId: string | null
}

export interface SlotOverride {
  slotKey: string
  /** False when only the hours were changed. */
  sellerSet: boolean
  sellerId: string | null
  hours: number | null
}

export interface LiveHoliday {
  date: string
  name: string
  /** 30 = +30% hourly pay. */
  premiumPercent: number
  /** Regular holidays pay a day off too; special ones don't. */
  paidIfOff: boolean
}

export interface HolidayRules {
  holidays: LiveHoliday[]
  /** Sellers who earn normal pay on holidays. */
  excludedSellerIds: string[]
}

export type SlotFlag = 'short' | 'ended_early' | 'no_sales_data'

export interface LiveSlot {
  /** `2026-12-29:morning`, `2026-12-29:custom-<live id>`, or
   *  `2026-12-30:holiday-<seller id>`. */
  key: string
  date: string
  /** 'holiday' is a day off that is paid, with no LIVE. */
  session: LiveSessionId | 'custom' | 'holiday'
  label: string
  liveIds: string[]
  startedAt: string
  endedAt: string | null
  lateMinutes: number
  /** Who the schedule says; null for custom LIVEs and unassigned sessions. */
  usualSellerId: string | null
  sellerId: string | null
  hours: number
  hoursEdited: boolean
  realCents: number
  /** When real sales stop changing. */
  salesFinalAt: string
  hourlyCents: number
  /** The holiday this session gets extra pay for. */
  holiday: { name: string; premiumPercent: number } | null
  holidayCents: number
  bonusCents: number
  payCents: number
  flags: SlotFlag[]
}

/** Minutes of pay lost for starting late in a session on `date`. */
export function lateDeductionMinutes(
  lateMinutes: number,
  date: string,
): number {
  const hours = Math.floor(lateMinutes / 60)
  const minutes = lateMinutes % 60
  if (minutes > LATE_GRACE_MINUTES) return (hours + 1) * 60
  return hours * 60 + (date >= SHORT_LATE_DEDUCTED_SINCE ? minutes : 0)
}

export function salesBonusCents(realCents: number, date: string): number {
  return salesBonuses(date).reduce(
    (sum, b) => (realCents >= b.fromCents ? sum + b.bonusCents : sum),
    0,
  )
}

/** The seller set for a session on a date: the latest change on or before it. */
export function usualSeller(
  sessionSellers: SessionSeller[],
  session: string,
  date: string,
): string | null {
  let current: SessionSeller | null = null
  for (const s of sessionSellers) {
    if (s.session !== session || s.effectiveFrom > date) continue
    if (!current || s.effectiveFrom > current.effectiveFrom) current = s
  }
  return current?.sellerId ?? null
}

export function slotKeyOf(live: {
  id: string
  startedAt: string
  endedAt: string | null
}): string {
  const { date, session } = placeLive(live.startedAt, live.endedAt)
  return session === 'custom'
    ? `${date}:custom-${live.id}`
    : `${date}:${session}`
}

export function buildSlots(
  lives: PayLive[],
  sessionSellers: SessionSeller[],
  overrides: SlotOverride[],
  holidayRules: HolidayRules = { holidays: [], excludedSellerIds: [] },
): LiveSlot[] {
  const groups = new Map<string, PayLive[]>()
  for (const live of lives) {
    const key = slotKeyOf(live)
    groups.set(key, [...(groups.get(key) ?? []), live])
  }
  const overrideByKey = new Map(overrides.map((o) => [o.slotKey, o]))

  return [...groups]
    .map(([key, group]) =>
      toSlot(key, group, sessionSellers, overrideByKey.get(key), holidayRules),
    )
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
}

function toSlot(
  key: string,
  group: PayLive[],
  sessionSellers: SessionSeller[],
  override: SlotOverride | undefined,
  { holidays, excludedSellerIds }: HolidayRules,
): LiveSlot {
  const lives = [...group].sort(
    (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
  )
  const placed = lives.map((l) => placeLive(l.startedAt, l.endedAt))
  const { date, session, start } = placed[0]
  const ended = lives.filter((l) => l.endedAt !== null)
  const endedAt =
    ended.length === lives.length
      ? ended.reduce((a, b) =>
          Date.parse(b.endedAt!) > Date.parse(a.endedAt!) ? b : a,
        ).endedAt
      : null
  const airMinutes = ended.reduce(
    (sum, l) =>
      sum + (Date.parse(l.endedAt!) - Date.parse(l.startedAt)) / 60_000,
    0,
  )
  const slotEnd = Math.max(...placed.map((p) => p.end ?? p.start))
  const flags: SlotFlag[] = []
  const usualSellerId = usualSeller(sessionSellers, session, date)

  let lateMinutes = 0
  let hours: number
  const schedule = placed[0].schedule
  if (schedule) {
    // The last LIVE's end decides which afternoon schedule applied.
    const last = placed[placed.length - 1].schedule ?? schedule
    // Whole minutes: 10:10:59 is still 10 minutes late.
    lateMinutes = Math.max(0, Math.floor((start - schedule.start) * 60 + 1e-6))
    hours = Math.max(
      0,
      last.end - schedule.start - lateDeductionMinutes(lateMinutes, date) / 60,
    )
    if (endedAt && slotEnd < last.end - LATE_GRACE_MINUTES / 60) {
      flags.push('ended_early')
    }
  } else {
    hours = Math.round((airMinutes / 60) * 2) / 2
  }
  if (endedAt && airMinutes < MIN_AIR_MINUTES) {
    hours = 0
    flags.push('short')
  }
  if (lives.some((l) => l.realCents === null)) flags.push('no_sales_data')

  const hoursEdited = override?.hours != null
  if (hoursEdited) hours = override.hours!
  const realCents = lives.reduce((sum, l) => sum + (l.realCents ?? 0), 0)
  const hourlyCents = Math.round(hours * HOURLY_RATE_CENTS)
  const bonusCents = salesBonusCents(realCents, date)
  const sellerId = override?.sellerSet ? override.sellerId : usualSellerId
  const holiday =
    sellerId && excludedSellerIds.includes(sellerId)
      ? undefined
      : holidays.find((h) => h.date === date && h.premiumPercent > 0)
  const holidayCents = Math.round(
    (hourlyCents * (holiday?.premiumPercent ?? 0)) / 100,
  )
  const lastMoment = Math.max(
    ...lives.map((l) => Date.parse(l.endedAt ?? l.startedAt)),
  )

  return {
    key,
    date,
    session,
    label:
      LIVE_SESSIONS.find((s) => s.id === session)?.label ??
      `${formatHour(Math.round(start * 2) / 2)} – ${formatHour(Math.round(slotEnd * 2) / 2)}`,
    liveIds: lives.map((l) => l.id),
    startedAt: lives[0].startedAt,
    endedAt,
    lateMinutes,
    usualSellerId,
    sellerId,
    hours,
    hoursEdited,
    realCents,
    salesFinalAt: new Date(
      lastMoment + SALES_FINAL_DAYS * 86_400_000,
    ).toISOString(),
    hourlyCents,
    holiday: holiday
      ? { name: holiday.name, premiumPercent: holiday.premiumPercent }
      : null,
    holidayCents,
    bonusCents,
    payCents: hourlyCents + holidayCents + bonusCents,
    flags,
  }
}

/**
 * Paid slots stay exactly as they were paid: later cancellations, edits or
 * a new usual seller never change them or pay someone else for them.
 */
export function applyPaid(slots: LiveSlot[], paid: LiveSlot[]): LiveSlot[] {
  const paidByKey = new Map(paid.map((s) => [s.key, s]))
  const keys = new Set(slots.map((s) => s.key))
  return [
    ...slots.map((s) => paidByKey.get(s.key) ?? s),
    ...paid.filter((s) => !keys.has(s.key)),
  ].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
}

/**
 * Pays each usual seller at least DAY_OFF_HOLIDAY_CENTS on a regular holiday,
 * like the staff payroll: whichever is higher, that or what their LIVEs
 * earned before the bonus. Only for days before `today`, since TikTok's data
 * runs up to yesterday.
 */
export function addDayOffHolidays(
  slots: LiveSlot[],
  sessionSellers: SessionSeller[],
  eligibleSellerIds: string[],
  holidays: LiveHoliday[],
  today: string,
): LiveSlot[] {
  const lives = slots.filter((s) => s.session !== 'holiday')
  const keys = new Set(slots.map((s) => s.key))
  const added: LiveSlot[] = []
  for (const holiday of holidays) {
    if (!holiday.paidIfOff || holiday.date >= today) continue
    const usual = LIVE_SESSIONS.map((s) =>
      usualSeller(sessionSellers, s.id, holiday.date),
    )
    for (const sellerId of eligibleSellerIds) {
      const key = `${holiday.date}:holiday-${sellerId}`
      if (!usual.includes(sellerId) || keys.has(key)) continue
      const earned = sumPay(
        lives.filter((s) => s.date === holiday.date && s.sellerId === sellerId),
      )
      const holidayCents =
        DAY_OFF_HOLIDAY_CENTS - earned.hourlyCents - earned.holidayCents
      if (holidayCents <= 0) continue
      const startedAt = `${holiday.date}T00:00:00+08:00`
      added.push({
        key,
        date: holiday.date,
        session: 'holiday',
        label: 'Holiday pay',
        liveIds: [],
        startedAt,
        endedAt: startedAt,
        lateMinutes: 0,
        usualSellerId: sellerId,
        sellerId,
        hours: 0,
        hoursEdited: false,
        realCents: 0,
        salesFinalAt: startedAt,
        hourlyCents: 0,
        holiday: {
          name: holiday.name,
          premiumPercent: holiday.premiumPercent,
        },
        holidayCents,
        bonusCents: 0,
        payCents: holidayCents,
        flags: [],
      })
    }
  }
  return [...slots, ...added].sort(
    (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
  )
}

export function sumPay(slots: LiveSlot[]) {
  return slots.reduce(
    (t, s) => ({
      hours: t.hours + s.hours,
      hourlyCents: t.hourlyCents + s.hourlyCents,
      holidayCents: t.holidayCents + s.holidayCents,
      bonusCents: t.bonusCents + s.bonusCents,
      payCents: t.payCents + s.payCents,
    }),
    { hours: 0, hourlyCents: 0, holidayCents: 0, bonusCents: 0, payCents: 0 },
  )
}
