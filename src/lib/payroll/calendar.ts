/** Month helpers for the pay calendar. Months are 'YYYY-MM' keys. */
import { addDays, dayOfWeek, periodForDate } from './compute'

export function monthRange(month: string): { start: string; end: string } {
  const start = `${month}-01`
  return { start, end: periodForDate(`${month}-16`).end }
}

export function shiftMonth(month: string, by: -1 | 1): string {
  const { start, end } = monthRange(month)
  return addDays(by === 1 ? end : start, by).slice(0, 7)
}

/** Weeks (Sun–Sat) covering the month; null = a day outside it. */
export function monthWeeks(month: string): Array<Array<string | null>> {
  const { start, end } = monthRange(month)
  const cells: Array<string | null> = Array.from(
    { length: dayOfWeek(start) },
    () => null,
  )
  for (let d = start; d <= end; d = addDays(d, 1)) cells.push(d)
  while (cells.length % 7 !== 0) cells.push(null)
  return Array.from({ length: cells.length / 7 }, (_, i) =>
    cells.slice(i * 7, i * 7 + 7),
  )
}

export interface DayShift {
  id: string
  clockInAt: string
  clockOutAt: string | null
  edited: boolean
  /** Break taken with the Break button (or set by the owner); null = the
   *  automatic unpaid break. */
  breakMinutes: number | null
  onBreak: boolean
}

/** Shifts per work date, in the order given (pass them oldest first). */
export function groupShiftsByDate(
  shifts: Array<{
    id: string
    work_date: string
    clock_in_at: string
    clock_out_at: string | null
    source: string
    break_minutes: number | null
    break_started_at: string | null
  }>,
): Map<string, DayShift[]> {
  const out = new Map<string, DayShift[]>()
  for (const sh of shifts) {
    const list = out.get(sh.work_date) ?? []
    list.push({
      id: sh.id,
      clockInAt: sh.clock_in_at,
      clockOutAt: sh.clock_out_at,
      edited: sh.source === 'manual',
      breakMinutes: sh.break_minutes,
      onBreak: sh.break_started_at !== null && sh.clock_out_at === null,
    })
    out.set(sh.work_date, list)
  }
  return out
}
