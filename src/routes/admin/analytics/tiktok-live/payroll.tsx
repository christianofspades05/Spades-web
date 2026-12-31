import { useState } from 'react'
import type { ReactNode } from 'react'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { z } from 'zod'
import {
  getLivePayroll,
  markLiveSellerPaid,
  saveLiveSeller,
  deleteLiveHoliday,
  saveLiveHoliday,
  setLiveSellerHolidayPay,
  setLiveSessionSeller,
  setLiveSlotHours,
  undoLiveSellerPaid,
} from '#/server/admin/live-payroll'
import type { LivePayrollData } from '#/server/admin/live-payroll'
import type { LiveSeller } from '#/server/admin/live-slots'
import { LIVE_SESSIONS } from '#/lib/analytics/live-sessions'
import { salesBonuses, sumPay } from '#/lib/live-pay/compute'
import {
  FLAG_TEXT,
  formatHours,
  holidayText,
  lateText,
  liveTimeText,
  salesFinalText,
} from '#/lib/live-pay/format'
import { nextPeriod, previousPeriod } from '#/lib/payroll/compute'
import { formatManilaDate, formatPeriod } from '#/lib/payroll/format'
import { getErrorMessage } from '#/lib/utils/errors'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { Card } from '#/components/admin/Card'
import { HolidaysCard } from '#/components/admin/HolidaysCard'
import {
  LiveSellerSelect,
  SellerOptions,
} from '#/components/admin/LiveSellerSelect'
import { LiveTabs } from '#/components/admin/LiveTabs'
import { OwnerOnlyError } from '#/components/admin/AttendanceTabs'
import { PageHeader } from '#/components/admin/PageHeader'
import {
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
  labelClassName,
  tableCellClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'

export const Route = createFileRoute('/admin/analytics/tiktok-live/payroll')({
  validateSearch: z.object({
    date: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
      .optional()
      .catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => getLivePayroll({ data: deps }),
  component: LivePayrollPage,
  errorComponent: OwnerOnlyError,
})

type Slot = LivePayrollData['slots'][number]
type Run = (action: () => Promise<unknown>) => Promise<boolean>

function LivePayrollPage() {
  const {
    slots,
    sellers,
    period,
    today,
    usualSellers,
    canEdit,
    publicHolidays,
  } = Route.useLoaderData()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run: Run = async (action) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      await router.invalidate()
      return true
    } catch (err) {
      setError(getErrorMessage(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const unassigned = slots.filter((s) => !s.sellerId && s.payCents > 0)
  const assigned = slots.filter((s) => s.sellerId)
  const paySheets = sellers
    .map((seller) => ({
      seller,
      slots: assigned.filter((s) => s.sellerId === seller.id),
    }))
    .filter((p) => p.slots.length > 0)
  const total = sumPay(assigned).payCents
  const paid = sumPay(assigned.filter((s) => s.paid)).payCents
  const [firstBonus, secondBonus] = salesBonuses(period.start)
  const pesos = (cents: number) => formatCentsAsPHP(cents).replace('.00', '')
  const goTo = (date: string) => navigate({ search: { date } })

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="TikTok LIVE"
        subtitle={`₱175 an hour. ₱300 bonus at ${pesos(firstBonus.fromCents)} real sales, or ₱800 at ${pesos(secondBonus.fromCents)}.`}
      />
      <LiveTabs active="payroll" show />

      <div className="mb-4 flex items-center gap-2">
        <button
          type="button"
          aria-label="Previous cutoff"
          className={buttonSecondaryClassName}
          onClick={() => goTo(previousPeriod(period).start)}
        >
          <ChevronLeft size={16} />
        </button>
        <h2 className="min-w-48 text-center text-base font-semibold text-neutral-900">
          {formatPeriod(period.start, period.end)}
        </h2>
        <button
          type="button"
          aria-label="Next cutoff"
          className={buttonSecondaryClassName}
          onClick={() => goTo(nextPeriod(period).start)}
        >
          <ChevronRight size={16} />
        </button>
      </div>

      {error && (
        <p role="alert" className="mb-4 text-sm text-red-600">
          {error}
        </p>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Stat label="Total pay" value={formatCentsAsPHP(total)} />
        <Stat label="Paid" value={formatCentsAsPHP(paid)} />
        <Stat label="Left to pay" value={formatCentsAsPHP(total - paid)} />
      </div>

      {canEdit && (
        <div className="mb-8 grid gap-4 lg:grid-cols-2">
          <SessionSellers
            key={period.start}
            periodStart={period.start}
            usualSellers={usualSellers}
            sellers={sellers}
            busy={busy}
            run={run}
          />
          <Sellers sellers={sellers} busy={busy} run={run} />
          <div className="lg:col-span-2">
            <HolidaysCard
              key={period.start}
              liveSellers
              holidays={publicHolidays.map((h) => ({
                id: h.id,
                employee_id: null,
                mark_date: h.date,
                note: h.name,
                paid_hours: h.paidIfOff ? 8 : 0,
                premium_percent: h.premiumPercent,
                locked: false,
              }))}
              employees={sellers.map((s) => ({
                id: s.id,
                full_name: s.name,
                is_active: s.isActive,
                holiday_pay: s.holidayPay,
              }))}
              from={period.start}
              to={period.end}
              onSave={(h) =>
                saveLiveHoliday({
                  data: {
                    id: h.id,
                    date: h.markDate,
                    name: h.note ?? '',
                    paidIfOff: h.paidHours > 0,
                    premiumPercent: h.premiumPercent,
                  },
                })
              }
              onRemove={(id) => deleteLiveHoliday({ data: { id } })}
              onHolidayPay={(id, holidayPay) =>
                setLiveSellerHolidayPay({ data: { id, holidayPay } })
              }
            />
          </div>
        </div>
      )}

      {unassigned.length > 0 && (
        <Section
          title={`Needs a seller (${unassigned.length})`}
          note={`${canEdit ? 'Choose who did these LIVEs. ' : ''}They aren't in the total yet.`}
        >
          <SlotTable
            slots={unassigned}
            today={today}
            sellers={sellers}
            canEdit={canEdit}
            run={run}
          />
        </Section>
      )}

      {paySheets.map(({ seller, slots: own }) => {
        const sum = sumPay(own)
        const sessions = own.filter((s) => s.session !== 'holiday').length
        const due = own.filter((s) => !s.paid)
        const dueCents = sumPay(due).payCents
        const notFinal = due.filter((s) => salesFinalText(s, today)).length
        const target = { sellerId: seller.id, periodStart: period.start }
        return (
          <Section
            key={seller.id}
            title={`${seller.name} · ${formatCentsAsPHP(sum.payCents)}`}
            note={`${sessions} ${sessions === 1 ? 'session' : 'sessions'} · ${formatHours(sum.hours)} ${formatCentsAsPHP(sum.hourlyCents)}${sum.holidayCents > 0 ? ` · holiday ${formatCentsAsPHP(sum.holidayCents)}` : ''} · bonus ${formatCentsAsPHP(sum.bonusCents)}`}
            action={
              <div className="flex flex-wrap items-center gap-2">
                {canEdit && due.length < own.length && (
                  <button
                    type="button"
                    disabled={busy}
                    className={buttonSecondaryClassName}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Undo the payment for ${seller.name}? The pay will be worked out again from the latest sales.`,
                        )
                      )
                        void run(() => undoLiveSellerPaid({ data: target }))
                    }}
                  >
                    Undo paid
                  </button>
                )}
                {due.length === 0 ? (
                  <span className="rounded-full bg-emerald-50 px-3 py-1 text-sm font-medium text-emerald-700">
                    Paid
                  </span>
                ) : !canEdit ? (
                  <span className="text-sm text-neutral-500">
                    {formatCentsAsPHP(dueCents)} left to pay
                  </span>
                ) : period.end >= today ? (
                  <span className="text-xs text-neutral-500">
                    You can mark this paid after the cutoff ends.
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    className={buttonPrimaryClassName}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Mark ${formatCentsAsPHP(dueCents)} as paid to ${seller.name}? This only records it. It doesn't send money.${notFinal > 0 ? ` Real sales of ${notFinal} ${notFinal === 1 ? 'session' : 'sessions'} aren't final yet, and the bonus won't change after this.` : ''}`,
                        )
                      )
                        void run(() =>
                          markLiveSellerPaid({
                            data: { ...target, expectedCents: dueCents },
                          }),
                        )
                    }}
                  >
                    Mark {formatCentsAsPHP(dueCents)} paid
                  </button>
                )}
              </div>
            }
          >
            <SlotTable
              slots={own}
              today={today}
              sellers={sellers}
              canEdit={canEdit}
              run={run}
            />
          </Section>
        )
      })}

      {slots.length === 0 && (
        <p className="text-sm text-neutral-500">No LIVEs in this cutoff yet.</p>
      )}

      <p className="mt-6 text-xs text-neutral-500">
        Real sales leave out orders cancelled within 3 days after the LIVE, then
        they&apos;re final. Failed deliveries and returns don&apos;t lower them.
        Sales that TikTok doesn&apos;t link to an order in the LIVE aren&apos;t
        counted. TikTok&apos;s data runs up to yesterday.
      </p>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card className="p-5">
      <p className="text-sm font-medium text-neutral-500">{label}</p>
      <p className="mt-2 text-xl font-semibold text-neutral-900">{value}</p>
    </Card>
  )
}

function Section({
  title,
  note,
  action,
  children,
}: {
  title: string
  note: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="mb-8">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold text-neutral-900">{title}</h3>
          <p className="text-sm text-neutral-500">{note}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

function SessionSellers({
  periodStart,
  usualSellers,
  sellers,
  busy,
  run,
}: {
  periodStart: string
  usualSellers: LivePayrollData['usualSellers']
  sellers: LiveSeller[]
  busy: boolean
  run: Run
}) {
  const [from, setFrom] = useState(periodStart)
  return (
    <Card className="p-5">
      <h3 className="font-semibold text-neutral-900">Usual seller</h3>
      <p className="mb-3 text-sm text-neutral-500">
        Their LIVEs in that session are filled in for you.
      </p>
      <label className={`${labelClassName} mb-3`}>
        Changes start on
        <input
          type="date"
          required
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          className={`${inputClassName} w-fit`}
        />
      </label>
      {usualSellers.map(({ session, sellerId }) => (
        <label
          key={session}
          className="flex items-center justify-between gap-3 border-t border-neutral-100 py-2 text-sm text-neutral-700"
        >
          {LIVE_SESSIONS.find((s) => s.id === session)?.label}
          <select
            value={sellerId ?? ''}
            disabled={busy || !from}
            onChange={(e) => {
              const next = e.target.value || null
              void run(() =>
                setLiveSessionSeller({
                  data: { session, sellerId: next, from },
                }),
              )
            }}
            className={inputClassName}
          >
            <option value="">No usual seller</option>
            <SellerOptions sellers={sellers} sellerId={sellerId} />
          </select>
        </label>
      ))}
    </Card>
  )
}

function Sellers({
  sellers,
  busy,
  run,
}: {
  sellers: LiveSeller[]
  busy: boolean
  run: Run
}) {
  const [name, setName] = useState('')
  return (
    <Card className="p-5">
      <h3 className="font-semibold text-neutral-900">LIVE sellers</h3>
      <p className="mb-3 text-sm text-neutral-500">
        They don&apos;t need an admin login.
      </p>
      <form
        className="mb-3 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          if (
            await run(() => saveLiveSeller({ data: { name, isActive: true } }))
          )
            setName('')
        }}
      >
        <input
          aria-label="Seller name"
          placeholder="Name, like Cosmo"
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={`${inputClassName} min-w-0 flex-1`}
        />
        <button
          type="submit"
          disabled={busy || !name.trim()}
          className={buttonPrimaryClassName}
        >
          Add seller
        </button>
      </form>
      {sellers.map((s) => (
        <div
          key={s.id}
          className="flex items-center gap-4 border-t border-neutral-100 py-2 text-sm"
        >
          <span
            className={`mr-auto ${s.isActive ? 'text-neutral-900' : 'text-neutral-400'}`}
          >
            {s.name}
            {!s.isActive && ' (inactive)'}
          </span>
          <button
            type="button"
            disabled={busy}
            className="text-neutral-600 underline"
            onClick={() => {
              const next = window.prompt('Seller name', s.name)?.trim()
              if (next && next !== s.name)
                void run(() =>
                  saveLiveSeller({
                    data: { id: s.id, name: next, isActive: s.isActive },
                  }),
                )
            }}
          >
            Rename
          </button>
          <button
            type="button"
            disabled={busy}
            className="text-neutral-600 underline"
            onClick={() =>
              void run(() =>
                saveLiveSeller({
                  data: { id: s.id, name: s.name, isActive: !s.isActive },
                }),
              )
            }
          >
            {s.isActive ? 'Deactivate' : 'Activate'}
          </button>
        </div>
      ))}
    </Card>
  )
}

function SlotTable({
  slots,
  today,
  sellers,
  canEdit,
  run,
}: {
  slots: Slot[]
  today: string
  sellers: LiveSeller[]
  canEdit: boolean
  run: Run
}) {
  const right = `${tableCellClassName} text-right whitespace-nowrap`
  return (
    <div className={tableWrapperClassName}>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr>
              <th className={tableHeadClassName}>Session</th>
              <th className={tableHeadClassName}>Seller</th>
              {[
                'Hours',
                'Hourly pay',
                'Holiday',
                'Real sales',
                'Bonus',
                'Pay',
              ].map((h) => (
                <th
                  key={h}
                  className={`${tableHeadClassName} text-right whitespace-nowrap`}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {slots.map((slot) => (
              <tr key={slot.key} className={tableRowClassName}>
                <td className={tableCellClassName}>
                  <span className="block font-medium whitespace-nowrap">
                    {formatManilaDate(slot.date)} · {slot.label}
                  </span>
                  <span className="block text-xs text-neutral-500">
                    {[
                      slot.session === 'custom' && 'Custom hours',
                      slot.session === 'holiday'
                        ? 'Regular holiday, at least ₱700 for the day'
                        : `LIVE ${liveTimeText(slot)}`,
                      slot.liveIds.length > 1 &&
                        `${slot.liveIds.length} LIVEs joined`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {lateText(slot) && (
                    <span className="block text-xs text-red-600">
                      {lateText(slot)}
                    </span>
                  )}
                  {slot.flags.map((f) => (
                    <span key={f} className="block text-xs text-amber-700">
                      {FLAG_TEXT[f]}
                    </span>
                  ))}
                </td>
                <td className={tableCellClassName}>
                  <LiveSellerSelect
                    slotKey={slot.key}
                    sellerId={slot.sellerId}
                    sellers={sellers}
                    disabled={
                      slot.paid || !canEdit || slot.session === 'holiday'
                    }
                  />
                </td>
                <td className={right}>
                  {slot.session === 'holiday' ? (
                    '—'
                  ) : canEdit && !slot.paid ? (
                    <HoursCell key={slot.hours} slot={slot} run={run} />
                  ) : (
                    formatHours(slot.hours)
                  )}
                </td>
                <td className={right}>{formatCentsAsPHP(slot.hourlyCents)}</td>
                <td className={right}>
                  {slot.holiday ? (
                    <>
                      {formatCentsAsPHP(slot.holidayCents)}
                      <span className="block text-xs text-neutral-500">
                        {holidayText(slot)}
                      </span>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td className={right}>
                  {formatCentsAsPHP(slot.realCents)}
                  {salesFinalText(slot, today) && (
                    <span className="block text-xs text-neutral-500">
                      {salesFinalText(slot, today)}
                    </span>
                  )}
                </td>
                <td className={right}>
                  {slot.bonusCents > 0
                    ? formatCentsAsPHP(slot.bonusCents)
                    : '—'}
                </td>
                <td className={`${right} font-semibold`}>
                  {formatCentsAsPHP(slot.payCents)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function HoursCell({ slot, run }: { slot: Slot; run: Run }) {
  // 3h 55m is 3.92 here.
  const shown = String(Math.round(slot.hours * 100) / 100)
  const [value, setValue] = useState(shown)
  const save = (hours: number | null) =>
    run(() => setLiveSlotHours({ data: { slotKey: slot.key, hours } }))
  return (
    <>
      <input
        type="number"
        aria-label="Paid hours"
        min={0}
        max={24}
        step={0.01}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        onBlur={async (e) => {
          const valid = value !== '' && e.currentTarget.validity.valid
          if (valid && value === shown) return
          if (!valid || !(await save(Number(value)))) setValue(shown)
        }}
        className="w-18 rounded-md border border-neutral-300 px-2 py-1 text-right text-sm"
      />
      {slot.hoursEdited && (
        <button
          type="button"
          onClick={() => void save(null)}
          className="mt-1 ml-auto block text-xs text-neutral-500 underline"
        >
          Edited, reset
        </button>
      )}
    </>
  )
}
