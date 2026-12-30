import { formatManilaTime, formatMinutes } from '#/lib/payroll/format'
import { LATE_GRACE_MINUTES, lateHours } from './compute'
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

/** null when on time or within the grace period. */
export function lateText(
  slot: Pick<LiveSlot, 'lateMinutes' | 'hoursEdited'>,
): string | null {
  if (slot.lateMinutes <= LATE_GRACE_MINUTES) return null
  const late = `${formatMinutes(slot.lateMinutes)} late`
  // Edited hours replace the rule, so nothing was deducted by it.
  return slot.hoursEdited
    ? late
    : `${late}, −${lateHours(slot.lateMinutes)}h pay`
}
