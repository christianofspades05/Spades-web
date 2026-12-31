import { useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import {
  deleteDayMark,
  saveDayMark,
  setHolidayPay,
} from '#/server/admin/payroll'
import { getErrorMessage } from '#/lib/utils/errors'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { formatManilaDate } from '#/lib/payroll/format'
import {
  DAY_OFF_HOLIDAY_CENTS,
  HOURLY_RATE_CENTS,
} from '#/lib/live-pay/compute'
import { hourlyHolidayExtra } from '#/lib/payroll/compute'
import { Badge } from './Badge'
import { Card } from './Card'
import {
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
  labelClassName,
} from './ui'

export interface HolidayRow {
  id: string
  employee_id: string | null
  mark_date: string
  note: string | null
  paid_hours: number
  premium_percent: number
  locked: boolean
}

interface FormState {
  id?: string
  employeeId: string | null
  date: string
  name: string
  paidHours: string
  premium: string
}

interface HolidayValues {
  id?: string
  employeeId: string | null
  markDate: string
  note: string | null
  paidHours: number
  premiumPercent: number
}

/** Starting points only — both numbers stay editable. */
const PRESETS = [
  { label: 'Regular holiday', paidHours: '8', premium: '100' },
  { label: 'Special holiday', paidHours: '0', premium: '30' },
]

const EXAMPLE_RATE_CENTS = 100_00
const EXAMPLE_HOURS = 8

function holidaySummary(
  paidHours: number,
  premium: number,
  liveSellers: boolean,
): string {
  const parts = []
  if (paidHours > 0) {
    parts.push(
      liveSellers
        ? `${formatCentsAsPHP(DAY_OFF_HOLIDAY_CENTS)} if no LIVE`
        : `Paid ${paidHours} hrs if off`,
    )
  }
  if (premium > 0) parts.push(`+${premium}% if working`)
  return parts.length > 0 ? parts.join(' · ') : 'No extra pay'
}

/** Holidays in the dates shown, with the owner's pay settings for each. */
export function HolidaysCard({
  holidays,
  employees,
  from,
  to,
  canAdd = true,
  liveSellers = false,
  onSave = (values) => saveDayMark({ data: { ...values, kind: 'holiday' } }),
  onRemove = (id) => deleteDayMark({ data: { id } }),
  onHolidayPay = (employeeId, holidayPay) =>
    setHolidayPay({ data: { employeeId, holidayPay } }),
}: {
  holidays: HolidayRow[]
  employees: Array<{
    id: string
    full_name: string
    is_active: boolean
    holiday_pay: boolean
  }>
  from: string
  to: string
  canAdd?: boolean
  /** On the LIVE seller payroll, which has its own holidays: a day off is
   *  either paid (any paid_hours above 0) or not. */
  liveSellers?: boolean
  onSave?: (values: HolidayValues) => Promise<unknown>
  onRemove?: (id: string) => Promise<unknown>
  onHolidayPay?: (id: string, holidayPay: boolean) => Promise<unknown>
}) {
  const router = useRouter()
  const [form, setForm] = useState<FormState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const activeStaff = employees.filter((e) => e.is_active)

  const set = (patch: Partial<FormState>) =>
    setForm((f) => (f ? { ...f, ...patch } : f))

  function open(next: FormState) {
    setError(null)
    setSaved(null)
    setForm(next)
  }

  async function run(fn: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await router.invalidate()
      return true
    } catch (err) {
      setError(getErrorMessage(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function save(f: FormState) {
    const ok = await run(() =>
      onSave({
        id: f.id,
        employeeId: f.employeeId,
        markDate: f.date,
        note: f.name.trim() || null,
        paidHours: Number(f.paidHours) || 0,
        premiumPercent: Number(f.premium) || 0,
      }),
    )
    if (!ok) return
    setForm(null)
    setSaved(
      f.date < from || f.date > to
        ? `Saved for ${formatManilaDate(f.date)}, which is outside the dates shown.`
        : null,
    )
  }

  const paidHours = Number(form?.paidHours) || 0
  const premium = Number(form?.premium) || 0
  const settings = { paid_hours: paidHours, premium_percent: premium }
  const fullDay = EXAMPLE_HOURS * EXAMPLE_RATE_CENTS
  const ifOff = hourlyHolidayExtra(settings, 0, EXAMPLE_RATE_CENTS)
  const ifWorking =
    fullDay + hourlyHolidayExtra(settings, fullDay, EXAMPLE_RATE_CENTS)
  const valid =
    !!form?.date &&
    paidHours >= 0 &&
    paidHours <= 24 &&
    premium >= 0 &&
    premium <= 500

  return (
    <Card className="mb-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-neutral-900">Holidays</h2>
        {canAdd && !form && (
          <button
            type="button"
            className={buttonSecondaryClassName}
            onClick={() =>
              open({
                employeeId: null,
                date: '',
                name: '',
                paidHours: PRESETS[0].paidHours,
                premium: PRESETS[0].premium,
              })
            }
          >
            Add holiday
          </button>
        )}
      </div>

      {liveSellers && (
        <p className="mt-1 text-sm text-neutral-500">
          Only for LIVE sellers. Staff holidays are in Fulfillment Payroll, and
          a change in one doesn't change the other. LIVE sellers get the
          increase on their hourly pay when they go LIVE. The sales bonus stays
          the same.
        </p>
      )}
      {holidays.length === 0 && !form && (
        <p className="mt-1 text-sm text-neutral-500">
          No holidays in these dates.
        </p>
      )}
      {holidays.length > 0 && (
        <ul className="mt-2 divide-y divide-neutral-100">
          {holidays.map((h) => (
            <li
              key={h.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
            >
              <span className="font-medium text-neutral-900">
                {formatManilaDate(h.mark_date)}
                {h.note ? ` · ${h.note}` : ''}
              </span>
              <span className="text-neutral-600">
                {holidaySummary(
                  Number(h.paid_hours),
                  Number(h.premium_percent),
                  liveSellers,
                )}
              </span>
              {h.locked ? (
                <Badge tone="info">Locked</Badge>
              ) : (
                <span className="ml-auto flex gap-3">
                  <button
                    type="button"
                    className="text-neutral-700 underline"
                    disabled={busy}
                    onClick={() =>
                      open({
                        id: h.id,
                        employeeId: h.employee_id,
                        date: h.mark_date,
                        name: h.note ?? '',
                        paidHours: String(Number(h.paid_hours)),
                        premium: String(Number(h.premium_percent)),
                      })
                    }
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="text-red-600 underline"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm('Remove this holiday and its pay?')) {
                        void run(() => onRemove(h.id))
                      }
                    }}
                  >
                    Remove
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {form && (
        <form
          className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) void save(form)
          }}
        >
          <div className="mb-3 flex flex-wrap gap-2">
            {PRESETS.map((p) => {
              const active =
                form.paidHours === p.paidHours && form.premium === p.premium
              return (
                <button
                  key={p.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    set({ paidHours: p.paidHours, premium: p.premium })
                  }
                  className={`rounded-md border px-3 py-1.5 text-sm font-medium ${
                    active
                      ? 'border-neutral-900 bg-neutral-900 text-white'
                      : 'border-neutral-300 bg-white text-neutral-700'
                  }`}
                >
                  {p.label}
                </button>
              )
            })}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className={labelClassName}>
              Date
              <input
                type="date"
                required
                className={inputClassName}
                value={form.date}
                onChange={(e) => set({ date: e.target.value })}
              />
            </label>
            <label className={labelClassName}>
              Name
              <input
                className={inputClassName}
                placeholder="e.g. Rizal Day"
                maxLength={200}
                value={form.name}
                onChange={(e) => set({ name: e.target.value })}
              />
            </label>
            {!liveSellers && (
              <label className={labelClassName}>
                Paid hours if not working
                <input
                  type="number"
                  min={0}
                  max={24}
                  step="0.5"
                  className={inputClassName}
                  value={form.paidHours}
                  onChange={(e) => set({ paidHours: e.target.value })}
                />
              </label>
            )}
            <label className={labelClassName}>
              Increase if working (%)
              <input
                type="number"
                min={0}
                max={500}
                step="any"
                className={inputClassName}
                value={form.premium}
                onChange={(e) => set({ premium: e.target.value })}
              />
            </label>
          </div>
          {liveSellers && (
            <label className="mt-3 flex items-center gap-2 text-sm text-neutral-800">
              <input
                type="checkbox"
                className="size-4"
                checked={paidHours > 0}
                onChange={(e) =>
                  set({ paidHours: e.target.checked ? '8' : '0' })
                }
              />
              Pay {formatCentsAsPHP(DAY_OFF_HOLIDAY_CENTS)} even with no LIVE
            </label>
          )}
          <p className="mt-3 text-sm text-neutral-700">
            {liveSellers ? (
              <>
                No LIVE that day ={' '}
                <strong>
                  {formatCentsAsPHP(paidHours > 0 ? DAY_OFF_HOLIDAY_CENTS : 0)}
                </strong>
                , 4-hour LIVE ={' '}
                <strong>
                  {formatCentsAsPHP(
                    4 * HOURLY_RATE_CENTS * (1 + premium / 100),
                  )}
                </strong>
              </>
            ) : (
              <>
                Example at ₱100/hr: day off ={' '}
                <strong>{formatCentsAsPHP(ifOff)}</strong>, working{' '}
                {EXAMPLE_HOURS} hrs ={' '}
                <strong>{formatCentsAsPHP(ifWorking)}</strong>
              </>
            )}
          </p>
          <p className="mt-1 text-xs text-neutral-500">
            {liveSellers
              ? 'The ₱700 is for usual sellers ticked under Who gets holiday pay. Someone who goes LIVE gets whichever is higher, not both.'
              : 'Applies to all active hourly staff ticked under Who gets holiday pay. Someone who works gets whichever is higher, not both. Monthly staff already have the day in their salary, so they only get the increase.'}
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="submit"
              className={buttonPrimaryClassName}
              disabled={busy || !valid}
            >
              {busy ? 'Saving…' : 'Save holiday'}
            </button>
            <button
              type="button"
              className={buttonSecondaryClassName}
              onClick={() => setForm(null)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {activeStaff.length > 0 && (
        <fieldset className="mt-3 border-t border-neutral-100 pt-3">
          <legend className="sr-only">Who gets holiday pay</legend>
          <p className="text-sm font-medium text-neutral-900">
            Who gets holiday pay
          </p>
          <p className="text-xs text-neutral-500">
            Untick someone to give them normal pay only, on every holiday.{' '}
            {liveSellers
              ? 'Sessions already paid don’t change.'
              : 'Finalized payrolls don’t change.'}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            {activeStaff.map((e) => (
              <label
                key={e.id}
                className="flex items-center gap-2 text-sm text-neutral-800"
              >
                <input
                  type="checkbox"
                  className="size-4"
                  checked={e.holiday_pay}
                  disabled={busy}
                  onChange={(ev) => {
                    const holidayPay = ev.target.checked
                    void run(() => onHolidayPay(e.id, holidayPay))
                  }}
                />
                {e.full_name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {saved && <p className="mt-2 text-sm text-neutral-600">{saved}</p>}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </Card>
  )
}
