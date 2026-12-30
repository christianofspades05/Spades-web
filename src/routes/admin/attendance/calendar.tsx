import { useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { z } from 'zod'
import { getPayCalendar } from '#/server/admin/payroll'
import type { PayCalendarDay } from '#/server/admin/payroll'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { monthWeeks, shiftMonth } from '#/lib/payroll/calendar'
import {
  WEEKDAYS,
  formatManilaDate,
  formatManilaTime,
  formatMinutes,
} from '#/lib/payroll/format'
import {
  ATTENDANCE_PAGE_CLASS,
  AttendanceTabs,
  OwnerOnlyError,
} from '#/components/admin/AttendanceTabs'
import { Card } from '#/components/admin/Card'
import { PageHeader } from '#/components/admin/PageHeader'
import { buttonSecondaryClassName, inputClassName } from '#/components/admin/ui'

export const Route = createFileRoute('/admin/attendance/calendar')({
  validateSearch: z.object({
    employee: z.string().uuid().optional().catch(undefined),
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional()
      .catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) =>
    getPayCalendar({ data: { employeeId: deps.employee, month: deps.month } }),
  component: PayCalendarPage,
  errorComponent: OwnerOnlyError,
})

const STATUS_TEXT: Partial<Record<PayCalendarDay['status'], string>> = {
  absent: 'Absent',
  leave: 'Leave',
  no_rate: 'No pay rate yet',
}

function monthLabel(month: string) {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${month}-01T00:00:00Z`))
}

/** "₱1,040" — whole pesos where there are no centavos, to fit a day box. */
const shortPay = (cents: number) => formatCentsAsPHP(cents).replace(/\.00$/, '')

/** "780 + (H) 700", the way the day's pay splits. */
function PayLine({ day }: { day: PayCalendarDay }) {
  const work = day.earnedCents - day.holidayCents
  if (day.holidayCents === 0) return <>{shortPay(day.earnedCents)}</>
  return (
    <>
      {work > 0 && <>{shortPay(work)} + </>}
      <span className="text-blue-700">(H) {shortPay(day.holidayCents)}</span>
    </>
  )
}

function DayDetails({ day }: { day: PayCalendarDay }) {
  const status = STATUS_TEXT[day.status]
  return (
    <>
      {day.shifts.map((s) => (
        <p key={s.id} className="text-neutral-600">
          {formatManilaTime(s.clockInAt)} –{' '}
          {s.clockOutAt ? formatManilaTime(s.clockOutAt) : 'now'}
        </p>
      ))}
      {day.workedMinutes > 0 && (
        <p className="text-neutral-600">{formatMinutes(day.workedMinutes)}</p>
      )}
      {status && <p className="text-neutral-500">{status}</p>}
      {day.uncountedShifts > 0 && (
        <p className="text-yellow-700">
          {day.shifts.some((s) => !s.clockOutAt)
            ? 'Not clocked out yet'
            : 'Over 14 hrs, not paid until fixed'}
        </p>
      )}
      {day.earnedCents > 0 && (
        <p className="font-semibold text-neutral-900">
          <PayLine day={day} />
        </p>
      )}
    </>
  )
}

function PayCalendarPage() {
  const data = Route.useLoaderData()
  const navigate = useNavigate({ from: Route.fullPath })
  const { month, today } = data
  const [picked, setPicked] = useState<string | null>(null)

  const days = new Map(data.days.map((d) => [d.date, d]))
  const holidays = new Map(data.holidays.map((h) => [h.date, h.name]))
  const selected = picked?.startsWith(month)
    ? picked
    : today.startsWith(month)
      ? today
      : null
  const selectedDay = selected ? days.get(selected) : undefined

  const total = (from: string, to: string) => {
    const list = data.days.filter((d) => d.date >= from && d.date <= to)
    return {
      pay: list.reduce((s, d) => s + d.earnedCents, 0),
      minutes: list.reduce((s, d) => s + d.workedMinutes, 0),
    }
  }
  const lastDay = data.end.slice(8)
  const totals = [
    { label: '1 – 15', ...total(`${month}-01`, `${month}-15`) },
    { label: `16 – ${lastDay}`, ...total(`${month}-16`, data.end) },
    { label: 'Whole month', ...total(`${month}-01`, data.end) },
  ]

  return (
    <div className={ATTENDANCE_PAGE_CLASS}>
      <h1 className="mb-4 text-lg font-semibold text-neutral-900 md:hidden">
        Pay calendar
      </h1>
      <div className="hidden md:block">
        <PageHeader title="Attendance & Payroll" />
      </div>
      <AttendanceTabs active="calendar" isOwner />

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center">
        <div className="flex items-center justify-between gap-2 md:justify-start">
          <button
            type="button"
            aria-label="Previous month"
            className={buttonSecondaryClassName}
            onClick={() =>
              navigate({
                search: (s) => ({ ...s, month: shiftMonth(month, -1) }),
              })
            }
          >
            <ChevronLeft size={16} />
          </button>
          <h2 className="min-w-40 text-center text-base font-semibold text-neutral-900">
            {monthLabel(month)}
          </h2>
          <button
            type="button"
            aria-label="Next month"
            className={buttonSecondaryClassName}
            onClick={() =>
              navigate({
                search: (s) => ({ ...s, month: shiftMonth(month, 1) }),
              })
            }
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <select
          aria-label="Staff"
          className={`${inputClassName} w-full md:ml-auto md:w-auto`}
          value={data.employeeId ?? ''}
          onChange={(e) =>
            navigate({ search: (s) => ({ ...s, employee: e.target.value }) })
          }
        >
          {data.employees.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
              {e.isActive ? '' : ' (inactive)'}
            </option>
          ))}
        </select>
      </div>

      <div className="mb-4 grid grid-cols-3 gap-2 md:gap-4">
        {totals.map((t) => (
          <Card key={t.label} className="p-3 md:p-4">
            <p className="text-xs text-neutral-500">{t.label}</p>
            <p className="text-sm font-semibold text-neutral-900 md:text-lg">
              {shortPay(t.pay)}
            </p>
            <p className="text-xs text-neutral-500">
              {formatMinutes(t.minutes)}
            </p>
          </Card>
        ))}
      </div>

      <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm">
        <div className="grid grid-cols-7 bg-neutral-50">
          {WEEKDAYS.map((w) => (
            <div
              key={w}
              className="py-2 text-center text-xs font-medium text-neutral-500"
            >
              {w}
            </div>
          ))}
        </div>
        {monthWeeks(month).map((week, i) => (
          <div key={i} className="grid grid-cols-7 border-t border-neutral-200">
            {week.map((date, j) => {
              const edge = j > 0 ? 'border-l border-neutral-200' : ''
              if (!date) {
                return <div key={j} className={`${edge} bg-neutral-50`} />
              }
              const day = days.get(date)
              const holiday = holidays.get(date)
              const number = (
                <span
                  className={`inline-flex size-6 items-center justify-center rounded-full text-xs font-medium ${
                    date === today
                      ? 'bg-neutral-900 text-white'
                      : 'text-neutral-700'
                  }`}
                >
                  {Number(date.slice(8))}
                </span>
              )
              return (
                <div
                  key={date}
                  className={`${edge} ${holiday ? 'bg-blue-50/60' : ''} min-w-0`}
                >
                  {/* Phones: number, hours and pay; tap for the rest. */}
                  <button
                    type="button"
                    aria-label={formatManilaDate(date)}
                    aria-pressed={date === selected}
                    onClick={() => setPicked(date)}
                    className={`flex h-18 w-full flex-col items-center gap-0.5 pt-1 text-[10px] leading-tight md:hidden ${
                      date === selected
                        ? 'ring-2 ring-neutral-900 ring-inset'
                        : ''
                    }`}
                  >
                    {number}
                    {day && day.workedMinutes > 0 && (
                      <span className="text-neutral-500">
                        {Math.round(day.workedMinutes / 6) / 10}h
                      </span>
                    )}
                    {day && day.earnedCents > 0 && (
                      <span className="font-semibold text-neutral-900">
                        ₱{Math.round(day.earnedCents / 100).toLocaleString()}
                      </span>
                    )}
                    {day && day.uncountedShifts > 0 && (
                      <span className="size-1.5 rounded-full bg-yellow-500" />
                    )}
                  </button>
                  <div className="hidden min-h-32 space-y-0.5 p-2 text-xs md:block">
                    {number}
                    {holiday && <p className="text-blue-700">{holiday}</p>}
                    {day && <DayDetails day={day} />}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>

      {selected && (
        <Card className="mt-3 space-y-1 p-4 text-sm md:hidden">
          <p className="font-semibold text-neutral-900">
            {formatManilaDate(selected)}
          </p>
          {holidays.has(selected) && (
            <p className="text-blue-700">{holidays.get(selected)}</p>
          )}
          {selectedDay ? (
            <DayDetails day={selectedDay} />
          ) : (
            <p className="text-neutral-500">No attendance or pay this day.</p>
          )}
        </Card>
      )}

      <p className="mt-3 text-xs text-neutral-500">
        (H) = holiday pay. Totals are before any adjustments made in Payroll.
      </p>
    </div>
  )
}
