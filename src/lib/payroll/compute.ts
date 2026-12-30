/**
 * Pure pay math for Staff Attendance & Payroll. No I/O — the server
 * function (src/server/admin/payroll.ts) loads rows and hands them here, so
 * the same inputs always give the same payroll (re-running Compute is
 * idempotent) and every rule is unit-tested (compute.test.ts).
 *
 * All calendar logic is Asia/Manila (fixed UTC+8, no DST). Money is integer
 * centavos; intermediate values stay fractional and are rounded once per
 * line item.
 */

const MANILA_OFFSET_MS = 8 * 60 * 60_000

/** Shifts open longer than this are flagged and left out of pay. */
export const MAX_SHIFT_HOURS = 14
/** Default rounding step for worked time per shift. */
export const DEFAULT_ROUND_MINUTES = 15
/** The unpaid break only applies to shifts longer than this. */
export const BREAK_THRESHOLD_MINUTES = 5 * 60

export type PayType = 'hourly' | 'monthly'

export interface PayProfile {
  pay_type: PayType
  hourly_rate_cents: number | null
  monthly_salary_cents: number | null
  work_days_per_week: number
  /** 0 = Sunday .. 6 = Saturday. */
  rest_days: number[]
  /** "HH:MM" or "HH:MM:SS", Manila time. */
  scheduled_start: string | null
  scheduled_hours_per_day: number
  unpaid_break_minutes: number
  late_grace_minutes: number
  deduct_lates: boolean
  overtime_enabled: boolean
  overtime_multiplier: number
  effective_from: string
  effective_to: string | null
}

export interface Shift {
  id: string
  clock_in_at: string
  clock_out_at: string | null
  break_minutes: number | null
  flagged?: boolean
}

export interface Adjustment {
  label: string
  amount_cents: number
}

export interface DayMark {
  /** null = applies to everyone (store holiday). */
  employee_id: string | null
  mark_date: string
  kind: 'holiday' | 'leave'
  /** Holidays: hours paid to hourly staff even if they don't work. */
  paid_hours?: number
  /** Holidays: increase on what's earned for hours worked (30 = +30%). */
  premium_percent?: number
}

export interface PayrollWarning {
  kind: 'open_shift' | 'long_shift' | 'flagged' | 'no_profile'
  shiftId?: string
  message: string
}

export interface PayrollItemResult {
  pay_type: PayType
  rate_snapshot_cents: number
  days_worked: number
  regular_hours: number
  overtime_hours: number
  late_minutes: number
  undertime_minutes: number
  absent_days: number
  base_pay_cents: number
  overtime_pay_cents: number
  holiday_pay_cents: number
  late_deduction_cents: number
  undertime_deduction_cents: number
  absence_deduction_cents: number
  gross_pay_cents: number
  net_pay_cents: number
}

// ---------------------------------------------------------------------------
// Manila date helpers
// ---------------------------------------------------------------------------

/** Manila calendar date (YYYY-MM-DD) an instant falls on. */
export function manilaDate(iso: string): string {
  return new Date(new Date(iso).getTime() + MANILA_OFFSET_MS)
    .toISOString()
    .slice(0, 10)
}

/** Minutes since Manila midnight for an instant. */
export function manilaMinuteOfDay(iso: string): number {
  const d = new Date(new Date(iso).getTime() + MANILA_OFFSET_MS)
  return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60
}

/** Day of week (0 = Sunday) of a YYYY-MM-DD date. */
export function dayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function datesBetween(start: string, end: string): string[] {
  const out: string[] = []
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d)
  return out
}

function lastDayOfMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate()
}

/** The semi-monthly period (1–15 or 16–end of month) containing `date`. */
export function periodForDate(date: string): { start: string; end: string } {
  const [y, m, d] = date.split('-').map(Number)
  const mm = String(m).padStart(2, '0')
  if (d <= 15) return { start: `${y}-${mm}-01`, end: `${y}-${mm}-15` }
  return {
    start: `${y}-${mm}-16`,
    end: `${y}-${mm}-${String(lastDayOfMonth(y, m)).padStart(2, '0')}`,
  }
}

export function previousPeriod(period: { start: string }): {
  start: string
  end: string
} {
  return periodForDate(addDays(period.start, -1))
}

export function nextPeriod(period: { end: string }): {
  start: string
  end: string
} {
  return periodForDate(addDays(period.end, 1))
}

function parseTimeToMinutes(t: string): number {
  const [h, m, s] = t.split(':').map(Number)
  return h * 60 + (m || 0) + (s || 0) / 60
}

// ---------------------------------------------------------------------------
// Rates
// ---------------------------------------------------------------------------

/** 313 working days/yr for a 6-day week, 261 for a 5-day week. */
export function annualFactor(workDaysPerWeek: number): number {
  return workDaysPerWeek === 5 ? 261 : 313
}

/** Monthly staff daily rate in (fractional) centavos: salary × 12 / factor. */
export function dailyRateCents(profile: PayProfile): number {
  return (
    ((profile.monthly_salary_cents ?? 0) * 12) /
    annualFactor(profile.work_days_per_week)
  )
}

/** Monthly staff per-minute rate in (fractional) centavos. */
export function perMinuteCents(profile: PayProfile): number {
  return dailyRateCents(profile) / profile.scheduled_hours_per_day / 60
}

/** The profile in effect on `date`, if any. */
export function profileOn(
  profiles: PayProfile[],
  date: string,
): PayProfile | null {
  return (
    profiles.find(
      (p) =>
        p.effective_from <= date &&
        (p.effective_to === null || p.effective_to >= date),
    ) ?? null
  )
}

// ---------------------------------------------------------------------------
// Shifts
// ---------------------------------------------------------------------------

export function shiftRawMinutes(shift: Shift): number | null {
  if (!shift.clock_out_at) return null
  return (
    (new Date(shift.clock_out_at).getTime() -
      new Date(shift.clock_in_at).getTime()) /
    60_000
  )
}

/** Worked minutes for one closed shift: (out − in) − unpaid break (only on
 *  shifts over 5 hrs, unless the owner overrode it), rounded to the nearest
 *  `roundTo` minutes. */
export function shiftWorkedMinutes(
  shift: Shift,
  profile: Pick<PayProfile, 'unpaid_break_minutes'>,
  roundTo = DEFAULT_ROUND_MINUTES,
): number {
  const raw = shiftRawMinutes(shift)
  if (raw === null) return 0
  const brk =
    shift.break_minutes ??
    (raw > BREAK_THRESHOLD_MINUTES ? profile.unpaid_break_minutes : 0)
  const worked = Math.max(0, raw - brk)
  return roundTo > 0 ? Math.round(worked / roundTo) * roundTo : worked
}

/** Minutes late for a clock-in, or 0 if within the grace period. Past the
 *  grace period the whole lateness counts (9:30 with a 9:00 start = 30). */
export function lateMinutes(
  clockInIso: string,
  profile: Pick<PayProfile, 'scheduled_start' | 'late_grace_minutes'>,
): number {
  if (!profile.scheduled_start) return 0
  const late =
    manilaMinuteOfDay(clockInIso) - parseTimeToMinutes(profile.scheduled_start)
  if (late <= profile.late_grace_minutes) return 0
  return Math.round(late)
}

// ---------------------------------------------------------------------------
// Period computation
// ---------------------------------------------------------------------------

export interface ComputeInput {
  employeeId: string
  period: { start: string; end: string }
  /** All profile versions for the employee (any order). */
  profiles: PayProfile[]
  shifts: Shift[]
  dayMarks: DayMark[]
  adjustments: Adjustment[]
  /** Manila "today" — days after it are never counted as absences. */
  today: string
  roundTo?: number
  /** False for inactive staff: they get no pay for holidays not worked. */
  isActive?: boolean
  /** False for staff left out of holiday pay: a holiday they work is a normal
   *  day, and one they don't work pays nothing extra. */
  holidayPay?: boolean
}

export interface ComputeOutput {
  item: PayrollItemResult | null
  warnings: PayrollWarning[]
}

export function totals(
  parts: Pick<
    PayrollItemResult,
    | 'base_pay_cents'
    | 'overtime_pay_cents'
    | 'holiday_pay_cents'
    | 'late_deduction_cents'
    | 'undertime_deduction_cents'
    | 'absence_deduction_cents'
  >,
  adjustments: Adjustment[],
): { gross_pay_cents: number; net_pay_cents: number } {
  const positive = adjustments
    .filter((a) => a.amount_cents > 0)
    .reduce((s, a) => s + a.amount_cents, 0)
  const negative = adjustments
    .filter((a) => a.amount_cents < 0)
    .reduce((s, a) => s + a.amount_cents, 0)
  const gross =
    parts.base_pay_cents +
    parts.overtime_pay_cents +
    parts.holiday_pay_cents -
    parts.late_deduction_cents -
    parts.undertime_deduction_cents -
    parts.absence_deduction_cents +
    positive
  return { gross_pay_cents: gross, net_pay_cents: gross + negative }
}

/** The holiday (if any) that applies to this person on `date`. */
export function holidayOn(
  dayMarks: DayMark[],
  employeeId: string,
  date: string,
): DayMark | null {
  const marks = dayMarks.filter(
    (m) =>
      m.kind === 'holiday' &&
      m.mark_date === date &&
      (m.employee_id === null || m.employee_id === employeeId),
  )
  // One set for this person wins over the one for everyone.
  return marks.find((m) => m.employee_id !== null) ?? marks.at(0) ?? null
}

/** True when `date` is only a holiday (not leave) and this person is left out
 *  of holiday pay, so working it is an ordinary workday. */
function isNormalHoliday(
  input: Pick<ComputeInput, 'dayMarks' | 'employeeId' | 'holidayPay'>,
  date: string,
): boolean {
  return (
    input.holidayPay === false &&
    !input.dayMarks.some(
      (m) =>
        m.kind === 'leave' &&
        m.mark_date === date &&
        (m.employee_id === null || m.employee_id === input.employeeId),
    )
  )
}

/** Extra holiday pay for hourly staff, on top of `workedPay` (what their
 *  hours earned at normal rates). They get the increased pay for the hours
 *  worked or the holiday's paid hours, whichever is higher — so working a
 *  short holiday shift never pays less than staying home. */
export function hourlyHolidayExtra(
  holiday: Pick<DayMark, 'paid_hours' | 'premium_percent'>,
  workedPay: number,
  hourlyRate: number,
  isActive = true,
): number {
  const increased = workedPay * (1 + (holiday.premium_percent ?? 0) / 100)
  const paidAnyway = isActive ? (holiday.paid_hours ?? 0) * hourlyRate : 0
  return Math.max(increased, paidAnyway) - workedPay
}

const round2 = (n: number) => Math.round(n * 100) / 100

export function computePayrollItem(input: ComputeInput): ComputeOutput {
  const { period, profiles, dayMarks, employeeId, today } = input
  const roundTo = input.roundTo ?? DEFAULT_ROUND_MINUTES
  const warnings: PayrollWarning[] = []

  const sortedProfiles = [...profiles].sort((a, b) =>
    a.effective_from.localeCompare(b.effective_from),
  )
  const periodDates = datesBetween(period.start, period.end)
  const periodProfiles = sortedProfiles.filter(
    (p) =>
      p.effective_from <= period.end &&
      (p.effective_to === null || p.effective_to >= period.start),
  )

  // Group usable shifts by the Manila date they started on.
  const byDate = new Map<string, Shift[]>()
  const sortedShifts = [...input.shifts].sort((a, b) =>
    a.clock_in_at.localeCompare(b.clock_in_at),
  )
  for (const shift of sortedShifts) {
    const date = manilaDate(shift.clock_in_at)
    if (date < period.start || date > period.end) continue
    const raw = shiftRawMinutes(shift)
    if (raw === null) {
      warnings.push({
        kind: 'open_shift',
        shiftId: shift.id,
        message: `Still clocked in since ${date} — not counted until closed`,
      })
      continue
    }
    if (raw > MAX_SHIFT_HOURS * 60) {
      warnings.push({
        kind: 'long_shift',
        shiftId: shift.id,
        message: `Shift on ${date} is over ${MAX_SHIFT_HOURS} hrs — not counted until fixed`,
      })
      continue
    }
    if (shift.flagged) {
      warnings.push({
        kind: 'flagged',
        shiftId: shift.id,
        message: `Shift on ${date} was edited or flagged — please double-check`,
      })
    }
    const list = byDate.get(date) ?? []
    list.push(shift)
    byDate.set(date, list)
  }

  if (periodProfiles.length === 0) {
    if (byDate.size > 0) {
      warnings.push({
        kind: 'no_profile',
        message: 'Has hours this period but no pay rate set',
      })
    }
    return { item: null, warnings }
  }

  const markedOff = new Set(
    dayMarks
      .filter((m) => m.employee_id === null || m.employee_id === employeeId)
      .map((m) => m.mark_date),
  )

  let regularMin = 0
  let overtimeMin = 0
  let lateMin = 0
  let undertimeMin = 0
  let absentDays = 0
  let daysWorked = 0
  let basePay = 0
  let overtimePay = 0
  let holidayPay = 0
  let lateDeduction = 0
  let undertimeDeduction = 0
  let absenceDeduction = 0

  for (const date of periodDates) {
    const profile = profileOn(sortedProfiles, date)
    if (!profile) continue
    const shifts = byDate.get(date) ?? []
    const worked = shifts.reduce(
      (s, sh) => s + shiftWorkedMinutes(sh, profile, roundTo),
      0,
    )
    const scheduledMin = profile.scheduled_hours_per_day * 60
    const holiday =
      date <= today && input.holidayPay !== false
        ? holidayOn(dayMarks, employeeId, date)
        : null
    const premium = (holiday?.premium_percent ?? 0) / 100
    if (shifts.length > 0) daysWorked += 1

    if (profile.pay_type === 'hourly') {
      const rate = profile.hourly_rate_cents ?? 0
      const reg = profile.overtime_enabled
        ? Math.min(worked, scheduledMin)
        : worked
      const ot = profile.overtime_enabled
        ? Math.max(0, worked - scheduledMin)
        : 0
      regularMin += reg
      overtimeMin += ot
      const regPay = (reg / 60) * rate
      const otPay = (ot / 60) * rate * profile.overtime_multiplier
      basePay += regPay
      overtimePay += otPay
      if (holiday) {
        holidayPay += Math.round(
          hourlyHolidayExtra(holiday, regPay + otPay, rate, input.isActive),
        )
      }
      continue
    }

    // Monthly
    const daily = dailyRateCents(profile)
    const perMin = perMinuteCents(profile)
    const isRestDay = profile.rest_days.includes(dayOfWeek(date))
    const isMarkedOff =
      markedOff.has(date) &&
      !(shifts.length > 0 && isNormalHoliday(input, date))

    if (shifts.length === 0) {
      if (!isRestDay && !isMarkedOff && date <= today) {
        absentDays += 1
        // Rounded per day so one absence is exactly one daily rate.
        absenceDeduction += Math.round(daily)
      }
      continue
    }

    // Holiday increase on the hours worked; the salary covers the day itself.
    holidayPay += Math.round(worked * perMin * premium)

    if (isRestDay || isMarkedOff) {
      if (premium > 0 && !isRestDay) {
        // The holiday's own increase replaces the flat overtime rule below;
        // only hours past the schedule are overtime.
        const ot = profile.overtime_enabled
          ? Math.max(0, worked - scheduledMin)
          : 0
        regularMin += worked - ot
        overtimeMin += ot
        overtimePay += ot * perMin * profile.overtime_multiplier
        continue
      }
      // Work on a day off: all of it is overtime when OT is paid.
      if (profile.overtime_enabled) {
        overtimeMin += worked
        overtimePay +=
          (worked / 60) *
          (daily / profile.scheduled_hours_per_day) *
          profile.overtime_multiplier
      } else {
        regularMin += worked
      }
      continue
    }

    const late = lateMinutes(shifts[0].clock_in_at, profile)
    // Undertime excludes the minutes already counted as late so lateness
    // isn't deducted twice.
    const under = Math.max(0, scheduledMin - worked - late)
    const ot = profile.overtime_enabled ? Math.max(0, worked - scheduledMin) : 0
    regularMin += worked - ot
    overtimeMin += ot
    overtimePay +=
      (ot / 60) *
      (daily / profile.scheduled_hours_per_day) *
      profile.overtime_multiplier
    if (profile.deduct_lates) {
      lateMin += late
      undertimeMin += under
      lateDeduction += late * perMin
      undertimeDeduction += under * perMin
    }
  }

  // Monthly base: salary / 2, prorated by the share of the period each
  // profile version covers (one profile for the whole period = exactly half).
  for (const p of periodProfiles) {
    if (p.pay_type !== 'monthly') continue
    const covered = periodDates.filter(
      (d) =>
        p.effective_from <= d &&
        (p.effective_to === null || p.effective_to >= d),
    ).length
    basePay +=
      ((p.monthly_salary_cents ?? 0) / 2) * (covered / periodDates.length)
  }

  const latest = periodProfiles[periodProfiles.length - 1]
  const parts = {
    base_pay_cents: Math.round(basePay),
    overtime_pay_cents: Math.round(overtimePay),
    holiday_pay_cents: holidayPay,
    late_deduction_cents: Math.round(lateDeduction),
    undertime_deduction_cents: Math.round(undertimeDeduction),
    absence_deduction_cents: absenceDeduction,
  }

  return {
    item: {
      pay_type: latest.pay_type,
      rate_snapshot_cents:
        latest.pay_type === 'hourly'
          ? (latest.hourly_rate_cents ?? 0)
          : (latest.monthly_salary_cents ?? 0),
      days_worked: daysWorked,
      regular_hours: round2(regularMin / 60),
      overtime_hours: round2(overtimeMin / 60),
      late_minutes: Math.round(lateMin),
      undertime_minutes: Math.round(undertimeMin),
      absent_days: absentDays,
      ...parts,
      ...totals(parts, input.adjustments),
    },
    warnings,
  }
}

// ---------------------------------------------------------------------------
// Per-day pay (what staff see on My Time)
// ---------------------------------------------------------------------------

export type DayPayStatus =
  | 'worked'
  /** Worked on a rest day (or an off day): only overtime pay, if any. */
  | 'worked_day_off'
  | 'absent'
  | 'holiday'
  | 'leave'
  | 'no_rate'

export interface DayPay {
  date: string
  status: DayPayStatus
  workedMinutes: number
  overtimeMinutes: number
  lateMinutes: number
  undertimeMinutes: number
  /** The part of earnedCents that is holiday pay. */
  holidayCents: number
  isHoliday: boolean
  /** What the day earned, in centavos, after its own late/undertime
   *  deductions. */
  earnedCents: number
  /** Shifts that day left out of pay (still open, or over 14 hrs). */
  uncountedShifts: number
}

/**
 * Day-by-day earnings for one employee over `period`, up to `today`. Uses the
 * same rules as computePayrollItem, applied per day:
 *
 * - Hourly: worked hours × rate (+ overtime past the scheduled hours).
 * - Monthly: each workday worked, holiday or leave earns the daily rate
 *   (salary × 12 / 313 or 261), less that day's late and undertime, plus
 *   overtime; absences earn nothing; rest days earn only overtime if worked.
 *
 * Adjustments aren't per-day, and monthly payroll pays exactly salary ÷ 2
 * per period, so the sum is an estimate of the period's pay, not the payslip.
 */
export function dailyPay(input: Omit<ComputeInput, 'adjustments'>): DayPay[] {
  const { period, dayMarks, employeeId, today } = input
  const roundTo = input.roundTo ?? DEFAULT_ROUND_MINUTES
  const profiles = [...input.profiles].sort((a, b) =>
    a.effective_from.localeCompare(b.effective_from),
  )
  const marks = new Map<string, 'holiday' | 'leave'>()
  for (const m of dayMarks) {
    if (m.employee_id === null || m.employee_id === employeeId) {
      // Leave is the more specific mark if a day has both.
      if (m.kind === 'leave' || !marks.has(m.mark_date)) {
        marks.set(m.mark_date, m.kind)
      }
    }
  }

  const byDate = new Map<string, Shift[]>()
  const uncounted = new Map<string, number>()
  for (const shift of [...input.shifts].sort((a, b) =>
    a.clock_in_at.localeCompare(b.clock_in_at),
  )) {
    const date = manilaDate(shift.clock_in_at)
    if (date < period.start || date > period.end) continue
    const raw = shiftRawMinutes(shift)
    if (raw === null || raw > MAX_SHIFT_HOURS * 60) {
      uncounted.set(date, (uncounted.get(date) ?? 0) + 1)
      continue
    }
    const list = byDate.get(date) ?? []
    list.push(shift)
    byDate.set(date, list)
  }

  const out: DayPay[] = []
  for (const date of datesBetween(period.start, period.end)) {
    const shifts = byDate.get(date) ?? []
    const skipped = uncounted.get(date) ?? 0
    const hasShift = shifts.length > 0 || skipped > 0
    if (date > today && !hasShift) continue
    const profile = profileOn(profiles, date)
    const holiday =
      date <= today && input.holidayPay !== false
        ? holidayOn(dayMarks, employeeId, date)
        : null
    const premium = (holiday?.premium_percent ?? 0) / 100
    const day: DayPay = {
      date,
      status: 'worked',
      workedMinutes: 0,
      overtimeMinutes: 0,
      lateMinutes: 0,
      undertimeMinutes: 0,
      holidayCents: 0,
      isHoliday: holiday !== null,
      earnedCents: 0,
      uncountedShifts: skipped,
    }
    if (!profile) {
      if (hasShift) out.push({ ...day, status: 'no_rate' })
      continue
    }
    const worked = shifts.reduce(
      (sum, sh) => sum + shiftWorkedMinutes(sh, profile, roundTo),
      0,
    )
    const scheduledMin = profile.scheduled_hours_per_day * 60
    day.workedMinutes = worked
    const mark = marks.get(date)
    const isRestDay = profile.rest_days.includes(dayOfWeek(date))

    if (profile.pay_type === 'hourly') {
      const rate = profile.hourly_rate_cents ?? 0
      if (!hasShift) {
        const paid = holiday
          ? Math.round(hourlyHolidayExtra(holiday, 0, rate, input.isActive))
          : 0
        if (paid > 0) {
          out.push({
            ...day,
            status: 'holiday',
            holidayCents: paid,
            earnedCents: paid,
          })
        }
        continue
      }
      const ot = profile.overtime_enabled
        ? Math.max(0, worked - scheduledMin)
        : 0
      day.overtimeMinutes = ot
      const workedPay =
        ((worked - ot) / 60) * rate +
        (ot / 60) * rate * profile.overtime_multiplier
      if (holiday) {
        day.holidayCents = Math.round(
          hourlyHolidayExtra(holiday, workedPay, rate, input.isActive),
        )
      }
      day.earnedCents = Math.round(workedPay) + day.holidayCents
      out.push(day)
      continue
    }

    // Monthly
    const daily = dailyRateCents(profile)
    const hourly = daily / profile.scheduled_hours_per_day
    if (!hasShift) {
      if (isRestDay) continue
      if (mark)
        out.push({ ...day, status: mark, earnedCents: Math.round(daily) })
      else out.push({ ...day, status: 'absent' })
      continue
    }
    if (shifts.length === 0) {
      // Only an open/overlong shift so far — nothing counted yet.
      out.push(day)
      continue
    }
    if (isRestDay || (mark && !isNormalHoliday(input, date))) {
      const allOvertime = premium === 0 || isRestDay
      const ot = profile.overtime_enabled
        ? allOvertime
          ? worked
          : Math.max(0, worked - scheduledMin)
        : 0
      day.holidayCents = Math.round((worked / 60) * hourly * premium)
      day.overtimeMinutes = ot
      const otPay = (ot / 60) * hourly * profile.overtime_multiplier
      // A paid holiday/leave still earns the daily rate on a workday.
      const basePay = !isRestDay && mark ? daily : 0
      day.status = 'worked_day_off'
      day.earnedCents = Math.round(basePay + otPay) + day.holidayCents
      out.push(day)
      continue
    }
    const late = lateMinutes(shifts[0].clock_in_at, profile)
    const under = Math.max(0, scheduledMin - worked - late)
    const ot = profile.overtime_enabled ? Math.max(0, worked - scheduledMin) : 0
    const perMin = perMinuteCents(profile)
    day.overtimeMinutes = ot
    day.lateMinutes = late
    day.undertimeMinutes = under
    day.earnedCents = Math.round(
      daily +
        (ot / 60) * hourly * profile.overtime_multiplier -
        (profile.deduct_lates ? (late + under) * perMin : 0),
    )
    out.push(day)
  }
  return out
}

/** True when `date` is inside a finalized or paid period — edits to
 *  attendance on that date must be rejected (the DB trigger
 *  attendance_logs_lock_guard enforces the same rule). */
export function isDateLocked(
  date: string,
  periods: Array<{ start_date: string; end_date: string; status: string }>,
): boolean {
  return periods.some(
    (p) => p.status !== 'draft' && date >= p.start_date && date <= p.end_date,
  )
}
