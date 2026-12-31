import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { z } from 'zod'
import { getLivePayCalendar } from '#/server/admin/live-payroll'
import type { LivePayCalendar } from '#/server/admin/live-payroll'
import { sumPay } from '#/lib/live-pay/compute'
import {
  FLAG_TEXT,
  formatHours,
  holidayText,
  lateText,
  liveTimeText,
  salesFinalText,
} from '#/lib/live-pay/format'
import { monthRange, monthWeeks, shiftMonth } from '#/lib/payroll/calendar'
import { WEEKDAYS, formatManilaDate, formatMonth } from '#/lib/payroll/format'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { Card } from '#/components/admin/Card'
import { LiveTabs } from '#/components/admin/LiveTabs'
import { OwnerOnlyError } from '#/components/admin/AttendanceTabs'
import { PageHeader } from '#/components/admin/PageHeader'
import { buttonSecondaryClassName, inputClassName } from '#/components/admin/ui'

export const Route = createFileRoute('/admin/analytics/tiktok-live/calendar')({
  validateSearch: z.object({
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional()
      .catch(undefined),
    seller: z.string().uuid().optional().catch(undefined),
    // Left out = the half of the month we're in.
    cutoff: z.enum(['first', 'second', 'month']).optional().catch(undefined),
  }),
  // Not `seller` or `cutoff`: those filter what is already loaded.
  loaderDeps: ({ search: { month } }) => ({ month }),
  loader: ({ deps }) => getLivePayCalendar({ data: deps }),
  component: LivePayCalendarPage,
  errorComponent: OwnerOnlyError,
})

type Slot = LivePayCalendar['slots'][number]

const shortPay = (cents: number) => formatCentsAsPHP(cents).replace(/\.00$/, '')

function LivePayCalendarPage() {
  const {
    slots: allSlots,
    sellers,
    publicHolidays,
    month,
    today,
  } = Route.useLoaderData()
  const search = Route.useSearch()
  const { seller } = search
  const navigate = Route.useNavigate()
  const [picked, setPicked] = useState<string | null>(null)

  const nameOf = new Map(sellers.map((s) => [s.id, s.name]))
  const slots = allSlots.filter((s) =>
    seller ? s.sellerId === seller : s.payCents > 0,
  )
  const holidays = new Map(
    publicHolidays.map((h) => [h.date, `${h.name} +${h.premiumPercent}%`]),
  )
  const byDate = new Map<string, Slot[]>()
  for (const s of slots) byDate.set(s.date, [...(byDate.get(s.date) ?? []), s])
  const { start, end } = monthRange(month)
  // LIVEs with no seller yet aren't anyone's pay.
  const payable = slots.filter((s) => s.sellerId)
  const monthName = formatMonth(month).slice(0, 3)
  const cutoffs = [
    {
      id: 'first' as const,
      label: `${monthName} 1 – 15`,
      from: start,
      to: `${month}-15`,
    },
    {
      id: 'second' as const,
      label: `${monthName} 16 – ${end.slice(8)}`,
      from: `${month}-16`,
      to: end,
    },
    { id: 'month' as const, label: 'Whole month', from: start, to: end },
  ].map((c) => ({
    ...c,
    ...sumPay(payable.filter((s) => s.date >= c.from && s.date <= c.to)),
  }))
  const cutoffId =
    search.cutoff ?? (Number(today.slice(8)) <= 15 ? 'first' : 'second')
  const cutoff = cutoffs.find((c) => c.id === cutoffId)!
  const inCutoff = (date: string) => date >= cutoff.from && date <= cutoff.to
  // Only the weeks of the cutoff; days outside it are blank.
  const weeks = monthWeeks(month)
    .map((week) => week.map((d) => (d && inCutoff(d) ? d : null)))
    .filter((week) => week.some(Boolean))
  const selected = [picked, today].find((d) => d && inCutoff(d)) ?? null

  const details = (list: Slot[]) =>
    list.map((s) => (
      <div
        key={s.key}
        className={`rounded px-1.5 py-1 ${
          !s.sellerId
            ? 'bg-amber-50 text-amber-800'
            : s.paid
              ? 'bg-emerald-50 text-emerald-900'
              : 'bg-neutral-100 text-neutral-900'
        }`}
      >
        <p className="font-medium">
          {s.sellerId ? nameOf.get(s.sellerId) : 'No seller'}
        </p>
        <p className="text-neutral-600">{s.label}</p>
        {s.session !== 'holiday' && (
          <>
            <p className="text-neutral-600">LIVE {liveTimeText(s)}</p>
            <p className="text-neutral-600">
              Real sales {formatCentsAsPHP(s.realCents)}
            </p>
          </>
        )}
        {salesFinalText(s, today) && (
          <p className="text-neutral-500">{salesFinalText(s, today)}</p>
        )}
        {s.holiday && s.session !== 'holiday' && (
          <p className="font-medium text-blue-700">
            {holidayText(s)}: +{shortPay(s.holidayCents)}
          </p>
        )}
        {lateText(s) && (
          <p className="font-medium text-red-600">{lateText(s)}</p>
        )}
        {s.flags.map((f) => (
          <p key={f} className="text-amber-700">
            {FLAG_TEXT[f]}
          </p>
        ))}
        <p className="font-medium">
          {s.session !== 'holiday' && `${formatHours(s.hours)} · `}
          {shortPay(s.payCents)}
          {s.bonusCents > 0 && ` (${shortPay(s.bonusCents)} bonus)`}
        </p>
      </div>
    ))

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="TikTok LIVE"
        subtitle="LIVE seller pay for each day."
      />
      <LiveTabs active="calendar" show />

      <div className="mb-4 flex flex-wrap items-center gap-2">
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
          {formatMonth(month)}
        </h2>
        <button
          type="button"
          aria-label="Next month"
          className={buttonSecondaryClassName}
          onClick={() =>
            navigate({ search: (s) => ({ ...s, month: shiftMonth(month, 1) }) })
          }
        >
          <ChevronRight size={16} />
        </button>
        <select
          aria-label="Seller"
          value={seller ?? ''}
          onChange={(e) =>
            navigate({
              search: (s) => ({ ...s, seller: e.target.value || undefined }),
            })
          }
          className={`${inputClassName} w-full sm:ml-auto sm:w-auto`}
        >
          <option value="">All sellers</option>
          {sellers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.isActive ? '' : ' (inactive)'}
            </option>
          ))}
        </select>
      </div>

      <div
        role="group"
        aria-label="Cutoff"
        className="mb-4 grid grid-cols-3 gap-2 md:gap-4"
      >
        {cutoffs.map((c) => {
          const active = c.id === cutoffId
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={active}
              onClick={() =>
                navigate({
                  search: (s) => ({ ...s, cutoff: c.id }),
                  replace: true,
                  resetScroll: false,
                })
              }
              className={`rounded-xl border p-3 text-left shadow-sm md:p-4 ${
                active
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-white text-neutral-900 hover:bg-neutral-50'
              }`}
            >
              <span className="block text-xs font-medium">{c.label}</span>
              <span className="block text-sm font-semibold md:text-lg">
                {shortPay(c.payCents)}
              </span>
              <span
                className={`block text-xs ${active ? 'text-neutral-300' : 'text-neutral-500'}`}
              >
                {formatHours(c.hours)}
              </span>
            </button>
          )
        })}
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
        {weeks.map((week, i) => (
          <div key={i} className="grid grid-cols-7 border-t border-neutral-200">
            {week.map((date, j) => {
              const edge = j > 0 ? 'border-l border-neutral-200' : ''
              if (!date)
                return <div key={j} className={`${edge} bg-neutral-50`} />
              const day = byDate.get(date) ?? []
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
                  {/* Phones: the day's pay; tap for who and when. */}
                  <button
                    type="button"
                    aria-label={formatManilaDate(date)}
                    aria-pressed={date === selected}
                    onClick={() => setPicked(date)}
                    className={`flex h-16 w-full flex-col items-center gap-0.5 pt-1 text-[10px] md:hidden ${
                      date === selected
                        ? 'ring-2 ring-neutral-900 ring-inset'
                        : ''
                    }`}
                  >
                    {number}
                    {day.some((s) => s.sellerId) && (
                      <span className="font-semibold text-neutral-900">
                        {shortPay(
                          sumPay(day.filter((s) => s.sellerId)).payCents,
                        )}
                      </span>
                    )}
                    {day.some((s) => !s.sellerId) && (
                      <span className="size-1.5 rounded-full bg-amber-500" />
                    )}
                  </button>
                  <div className="hidden min-h-28 space-y-1 p-1.5 text-xs md:block">
                    {number}
                    {holiday && <p className="text-blue-700">{holiday}</p>}
                    {details(day)}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>

      {selected && (
        <Card className="mt-3 space-y-2 p-4 text-sm md:hidden">
          <p className="font-semibold text-neutral-900">
            {formatManilaDate(selected)}
          </p>
          {holidays.has(selected) && (
            <p className="text-blue-700">{holidays.get(selected)}</p>
          )}
          {byDate.has(selected) ? (
            details(byDate.get(selected)!)
          ) : (
            <p className="text-neutral-500">No LIVEs this day.</p>
          )}
        </Card>
      )}

      <p className="mt-3 text-xs text-neutral-500">
        Green is paid. Yellow still needs a seller and isn&apos;t in the totals.
        Blue days are holidays. Regular holidays pay ₱700 even with no LIVE, and
        LIVEs that day get the increase.
      </p>
    </div>
  )
}
