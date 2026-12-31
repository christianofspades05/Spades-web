import { manilaDate } from '#/lib/payroll/compute'
import {
  formatManilaDate,
  formatManilaTime,
  formatMinutes,
} from '#/lib/payroll/format'
import { lateDeductionMinutes } from './compute'
import type { LiveSlot, SlotFlag } from './compute'

export const FLAG_TEXT: Record<SlotFlag, string> = {
  short: 'Under 30 minutes, not paid',
  ended_early: 'Ended early, check the hours',
  no_sales_data: 'Too old to know the real sales',
}

/** "7:08 PM – 10:00 PM (2h 52m)", when the LIVE really ran. */
export function liveTimeText(
  slot: Pick<LiveSlot, 'startedAt' | 'endedAt'>,
): string {
  const start = formatManilaTime(slot.startedAt)
  if (!slot.endedAt) return `${start} – now`
  const minutes =
    (Date.parse(slot.endedAt) - Date.parse(slot.startedAt)) / 60_000
  return `${start} – ${formatManilaTime(slot.endedAt)} (${formatMinutes(minutes)})`
}

/** null when on time, or when being late cost nothing. */
export function lateText(
  slot: Pick<LiveSlot, 'date' | 'lateMinutes' | 'hoursEdited'>,
): string | null {
  const deducted = lateDeductionMinutes(slot.lateMinutes, slot.date)
  if (deducted === 0) return null
  const late = `${formatMinutes(slot.lateMinutes)} late`
  // Edited hours replace the rule, so nothing was deducted by it.
  return slot.hoursEdited ? late : `${late}, −${formatMinutes(deducted)} pay`
}

/** "Rizal Day +100%", or null on a normal day. */
export function holidayText(
  slot: Pick<LiveSlot, 'holiday' | 'session'>,
): string | null {
  if (slot.session === 'holiday') return slot.holiday?.name ?? null
  return slot.holiday && `${slot.holiday.name} +${slot.holiday.premiumPercent}%`
}

/** When real sales stop changing, or null once they have. */
export function salesFinalText(
  slot: Pick<LiveSlot, 'salesFinalAt'>,
  today: string,
): string | null {
  const date = manilaDate(slot.salesFinalAt)
  return date < today ? null : `Final after ${formatManilaDate(date)}`
}

/** 3.75 → "3h 45m". */
export const formatHours = (hours: number) => formatMinutes(hours * 60)
