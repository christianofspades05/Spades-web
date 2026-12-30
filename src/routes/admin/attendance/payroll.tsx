import { Fragment, useState } from 'react'
import { z } from 'zod'
import { createFileRoute, useNavigate, useRouter } from '@tanstack/react-router'
import {
  computePayroll,
  deleteDayMark,
  finalizePayroll,
  getPayroll,
  markPayrollPaid,
  saveDayMark,
  updatePayrollItem,
} from '#/server/admin/payroll'
import type { PayrollPageData } from '#/server/admin/payroll'
import { getErrorMessage } from '#/lib/utils/errors'
import { formatCentsAsPHP, pesosToCents } from '#/lib/utils/money'
import { formatManilaDate, formatPeriod } from '#/lib/payroll/format'
import { payrollCsv, payslipHtml } from '#/lib/payroll/export'
import {
  ATTENDANCE_PAGE_CLASS,
  AttendanceTabs,
  OwnerOnlyError,
} from '#/components/admin/AttendanceTabs'
import { Badge } from '#/components/admin/Badge'
import { Card } from '#/components/admin/Card'
import { HolidaysCard } from '#/components/admin/HolidaysCard'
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

export const Route = createFileRoute('/admin/attendance/payroll')({
  validateSearch: z.object({
    period: z.string().uuid().optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => getPayroll({ data: { periodId: deps.period } }),
  component: PayrollPage,
  errorComponent: OwnerOnlyError,
})

type Item = PayrollPageData['items'][number]

const STATUS_TONE = {
  draft: 'warning',
  finalized: 'info',
  paid: 'success',
} as const
const STATUS_LABEL = {
  draft: 'Draft',
  finalized: 'Finalized (locked)',
  paid: 'Paid',
}

function money(cents: number) {
  return formatCentsAsPHP(cents)
}

function PayrollPage() {
  const data = Route.useLoaderData()
  const router = useRouter()
  const navigate = useNavigate({ from: Route.fullPath })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const { period } = data
  const isDraft = period.status === 'draft'

  async function run(fn: () => Promise<unknown>, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return
    setBusy(true)
    setError(null)
    try {
      await fn()
      await router.invalidate()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const totalNet = data.items.reduce((s, i) => s + i.net_pay_cents, 0)

  function downloadCsv() {
    const blob = new Blob([payrollCsv(data.items)], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `spades-payroll-${period.start_date}-to-${period.end_date}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  function openPayslip(item: Item) {
    const w = window.open('', '_blank')
    if (!w) return
    w.document.write(payslipHtml(item, period))
    w.document.close()
  }

  return (
    <div className={ATTENDANCE_PAGE_CLASS}>
      <h1 className="mb-4 text-lg font-semibold text-neutral-900 md:hidden">
        Payroll
      </h1>
      <div className="hidden md:block">
        <PageHeader title="Attendance & Payroll" />
      </div>
      <AttendanceTabs active="payroll" isOwner />

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center">
        <select
          className={`${inputClassName} w-full md:w-auto`}
          value={period.id}
          onChange={(e) => navigate({ search: { period: e.target.value } })}
        >
          {data.periods.map((p) => (
            <option key={p.id} value={p.id}>
              {formatPeriod(p.start_date, p.end_date)} ·{' '}
              {STATUS_LABEL[p.status]}
            </option>
          ))}
        </select>
        <div className="flex items-center justify-between gap-2 md:contents">
          <Badge tone={STATUS_TONE[period.status]}>
            {STATUS_LABEL[period.status]}
          </Badge>
          {data.items.length > 0 && (
            <p className="text-sm font-semibold md:hidden">
              Total {money(totalNet)}
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 md:ml-auto md:flex md:flex-wrap [&>button]:w-full md:[&>button]:w-fit [&>button]:py-3 md:[&>button]:py-2">
          {isDraft && (
            <button
              type="button"
              className={buttonSecondaryClassName}
              disabled={busy}
              onClick={() =>
                run(() => computePayroll({ data: { periodId: period.id } }))
              }
            >
              {period.computed_at ? 'Re-compute' : 'Compute'}
            </button>
          )}
          {isDraft && (
            <button
              type="button"
              className={buttonPrimaryClassName}
              disabled={busy || !period.computed_at || data.stale}
              onClick={() =>
                run(
                  () => finalizePayroll({ data: { periodId: period.id } }),
                  'Finalize this payroll? It will be locked — hours and pay for these dates can’t be changed after.',
                )
              }
            >
              Finalize
            </button>
          )}
          {period.status === 'finalized' && (
            <button
              type="button"
              className={buttonPrimaryClassName}
              disabled={busy}
              onClick={() =>
                run(
                  () => markPayrollPaid({ data: { periodId: period.id } }),
                  'Mark this payroll as paid?',
                )
              }
            >
              Mark as paid
            </button>
          )}
          {data.items.length > 0 && (
            <button
              type="button"
              className={buttonSecondaryClassName}
              onClick={downloadCsv}
            >
              Download CSV
            </button>
          )}
        </div>
      </div>

      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}

      {isDraft && data.stale && (
        <p className="mb-4 rounded-md bg-yellow-50 px-3 py-2 text-sm text-yellow-800">
          Hours changed since the last Compute — press Re-compute before
          finalizing.
        </p>
      )}

      {data.warnings.length > 0 && (
        <Card className="mb-4 border-yellow-200 bg-yellow-50 p-4">
          <p className="mb-1 text-sm font-semibold text-yellow-900">
            Check these first
          </p>
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-yellow-900">
            {data.warnings.map((w, i) => (
              <li key={i}>
                <strong>{w.employeeName}:</strong> {w.message}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {data.items.length === 0 ? (
        <Card className="p-6 text-sm text-neutral-600">
          {isDraft
            ? 'Nothing computed yet. Press Compute to build this period’s payroll from attendance.'
            : 'No payroll items in this period.'}
        </Card>
      ) : (
        <>
          {/* Phones: one card per staff member, tap for the breakdown. */}
          <div className="flex flex-col gap-2 md:hidden">
            {data.items.map((i) => (
              <MobilePayCard
                key={i.id}
                item={i}
                isDraft={isDraft}
                editing={editing === i.id}
                onAdjust={() => setEditing(editing === i.id ? null : i.id)}
                onDone={() => setEditing(null)}
                onPayslip={() => openPayslip(i)}
              />
            ))}
          </div>
          <div
            className={`${tableWrapperClassName} hidden overflow-x-auto md:block`}
          >
            <table className="w-full">
              <thead>
                <tr>
                  {[
                    'Staff',
                    'Days',
                    'Hours',
                    'OT',
                    'Late',
                    'Absent',
                    'Base',
                    'Holiday',
                    'Deductions',
                    'Adjustments',
                    'Net',
                    '',
                  ].map((h) => (
                    <th
                      key={h}
                      className={`${tableHeadClassName} whitespace-nowrap`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => {
                  const deductions =
                    i.late_deduction_cents +
                    i.undertime_deduction_cents +
                    i.absence_deduction_cents
                  const adj = i.adjustments.reduce(
                    (s, a) => s + a.amount_cents,
                    0,
                  )
                  return (
                    <Fragment key={i.id}>
                      <tr className={tableRowClassName}>
                        <td className={tableCellClassName}>
                          <p className="font-medium">{i.employeeName}</p>
                          <p className="text-xs text-neutral-500">
                            {i.pay_type === 'hourly' ? 'Hourly' : 'Monthly'}
                          </p>
                        </td>
                        <td className={tableCellClassName}>{i.days_worked}</td>
                        <td className={tableCellClassName}>
                          {Number(i.regular_hours)}
                        </td>
                        <td className={tableCellClassName}>
                          {Number(i.overtime_hours) || ''}
                          {i.overtime_pay_cents > 0 && (
                            <p className="text-xs text-neutral-500">
                              {money(i.overtime_pay_cents)}
                            </p>
                          )}
                        </td>
                        <td className={tableCellClassName}>
                          {i.late_minutes + i.undertime_minutes > 0
                            ? `${i.late_minutes + i.undertime_minutes}m`
                            : ''}
                        </td>
                        <td className={tableCellClassName}>
                          {i.absent_days || ''}
                        </td>
                        <td
                          className={`${tableCellClassName} whitespace-nowrap`}
                        >
                          {money(i.base_pay_cents)}
                        </td>
                        <td
                          className={`${tableCellClassName} whitespace-nowrap`}
                        >
                          {i.holiday_pay_cents > 0
                            ? `+${money(i.holiday_pay_cents)}`
                            : ''}
                        </td>
                        <td
                          className={`${tableCellClassName} whitespace-nowrap text-red-600`}
                        >
                          {deductions > 0 ? `−${money(deductions)}` : ''}
                        </td>
                        <td
                          className={`${tableCellClassName} whitespace-nowrap`}
                        >
                          {adj !== 0 &&
                            (adj > 0 ? '+' : '−') + money(Math.abs(adj))}
                        </td>
                        <td
                          className={`${tableCellClassName} whitespace-nowrap font-semibold`}
                        >
                          {money(i.net_pay_cents)}
                        </td>
                        <td
                          className={`${tableCellClassName} whitespace-nowrap`}
                        >
                          <div className="flex gap-3">
                            {isDraft && (
                              <button
                                type="button"
                                className="text-sm text-neutral-700 underline"
                                onClick={() =>
                                  setEditing(editing === i.id ? null : i.id)
                                }
                              >
                                Adjust
                              </button>
                            )}
                            <button
                              type="button"
                              className="text-sm text-neutral-700 underline"
                              onClick={() => openPayslip(i)}
                            >
                              Payslip
                            </button>
                          </div>
                        </td>
                      </tr>
                      {editing === i.id && (
                        <tr>
                          <td colSpan={12} className="bg-neutral-50 px-4 py-3">
                            <AdjustmentsEditor
                              item={i}
                              onDone={() => setEditing(null)}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
                <tr className="border-t border-neutral-200 bg-neutral-50">
                  <td
                    colSpan={10}
                    className={`${tableCellClassName} text-right font-semibold`}
                  >
                    Total net
                  </td>
                  <td
                    className={`${tableCellClassName} whitespace-nowrap font-semibold`}
                  >
                    {money(totalNet)}
                  </td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="mt-8">
        <HolidaysCard
          key={period.id}
          holidays={data.dayMarks
            .filter((m) => m.kind === 'holiday')
            .map((m) => ({ ...m, locked: !isDraft }))}
          employees={data.employees}
          from={period.start_date}
          to={period.end_date}
          canAdd={isDraft}
        />
      </div>
      <LeaveDays key={`leave-${period.id}`} data={data} />
    </div>
  )
}

function MobilePayCard({
  item,
  isDraft,
  editing,
  onAdjust,
  onDone,
  onPayslip,
}: {
  item: Item
  isDraft: boolean
  editing: boolean
  onAdjust: () => void
  onDone: () => void
  onPayslip: () => void
}) {
  const [open, setOpen] = useState(false)
  const row = (label: string, value: string, tone = '') => (
    <div className="flex justify-between py-1 text-sm">
      <span className="text-neutral-500">{label}</span>
      <span className={tone}>{value}</span>
    </div>
  )
  return (
    <div className="rounded-xl border border-neutral-200 bg-white shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-3 p-4 text-left"
      >
        <div className="min-w-0">
          <p className="font-medium text-neutral-900">{item.employeeName}</p>
          <p className="text-xs text-neutral-500">
            {item.pay_type === 'hourly' ? 'Hourly' : 'Monthly'} ·{' '}
            {item.days_worked} days · {Number(item.regular_hours)} hrs
            {item.absent_days > 0 && ` · ${item.absent_days} absent`}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-lg font-semibold">{money(item.net_pay_cents)}</p>
          <p className="text-xs text-neutral-400">
            {open ? 'Hide' : 'Details'}
          </p>
        </div>
      </button>
      {open && (
        <div className="border-t border-neutral-100 px-4 py-3">
          {row('Base pay', money(item.base_pay_cents))}
          {item.overtime_pay_cents > 0 &&
            row(
              `Overtime (${Number(item.overtime_hours)} hrs)`,
              money(item.overtime_pay_cents),
            )}
          {item.holiday_pay_cents > 0 &&
            row('Holiday pay', `+${money(item.holiday_pay_cents)}`)}
          {item.late_deduction_cents > 0 &&
            row(
              `Late (${item.late_minutes}m)`,
              `−${money(item.late_deduction_cents)}`,
              'text-red-600',
            )}
          {item.undertime_deduction_cents > 0 &&
            row(
              `Undertime (${item.undertime_minutes}m)`,
              `−${money(item.undertime_deduction_cents)}`,
              'text-red-600',
            )}
          {item.absence_deduction_cents > 0 &&
            row(
              `Absences (${item.absent_days})`,
              `−${money(item.absence_deduction_cents)}`,
              'text-red-600',
            )}
          {item.adjustments.map((a, idx) => (
            <div key={idx}>
              {row(
                a.label,
                `${a.amount_cents < 0 ? '−' : '+'}${money(Math.abs(a.amount_cents))}`,
                a.amount_cents < 0 ? 'text-red-600' : '',
              )}
            </div>
          ))}
          <div className="mt-1 flex justify-between border-t border-neutral-200 pt-2 font-semibold">
            <span>Net pay</span>
            <span>{money(item.net_pay_cents)}</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {isDraft && (
              <button
                type="button"
                className={`${buttonSecondaryClassName} w-full py-3`}
                onClick={onAdjust}
              >
                Adjust
              </button>
            )}
            <button
              type="button"
              className={`${buttonSecondaryClassName} w-full py-3 ${isDraft ? '' : 'col-span-2'}`}
              onClick={onPayslip}
            >
              Payslip
            </button>
          </div>
          {editing && (
            <div className="mt-3">
              <AdjustmentsEditor item={item} onDone={onDone} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function AdjustmentsEditor({
  item,
  onDone,
}: {
  item: Item
  onDone: () => void
}) {
  const router = useRouter()
  const [rows, setRows] = useState(
    item.adjustments.map((a) => ({
      label: a.label,
      amount: String(a.amount_cents / 100),
    })),
  )
  const [notes, setNotes] = useState(item.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    setBusy(true)
    setError(null)
    try {
      await updatePayrollItem({
        data: {
          itemId: item.id,
          adjustments: rows
            .filter(
              (r) =>
                r.label.trim() && r.amount !== '' && Number(r.amount) !== 0,
            )
            .map((r) => ({
              label: r.label.trim(),
              amount_cents: pesosToCents(Number(r.amount)),
            })),
          notes: notes.trim() || null,
        },
      })
      await router.invalidate()
      onDone()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const presets = [
    'Bonus',
    'Holiday pay',
    'Cash advance',
    'SSS',
    'PhilHealth',
    'Pag-IBIG',
    'Tax',
  ]

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-neutral-500">
        Use a plus amount for extra pay (bonus, holiday pay) and a minus amount
        for deductions (cash advance, SSS, PhilHealth, Pag-IBIG, tax).
      </p>
      {rows.map((r, idx) => (
        <div key={idx} className="flex flex-wrap gap-2">
          <input
            list="adjustment-labels"
            className={inputClassName}
            placeholder="Label"
            value={r.label}
            onChange={(e) =>
              setRows(
                rows.map((x, j) =>
                  j === idx ? { ...x, label: e.target.value } : x,
                ),
              )
            }
          />
          <input
            type="number"
            step="0.01"
            className={`${inputClassName} w-36`}
            placeholder="₱ (− to deduct)"
            value={r.amount}
            onChange={(e) =>
              setRows(
                rows.map((x, j) =>
                  j === idx ? { ...x, amount: e.target.value } : x,
                ),
              )
            }
          />
          <button
            type="button"
            className="text-sm text-red-600"
            onClick={() => setRows(rows.filter((_, j) => j !== idx))}
          >
            Remove
          </button>
        </div>
      ))}
      <datalist id="adjustment-labels">
        {presets.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
      <button
        type="button"
        className="w-fit text-sm text-neutral-700 underline"
        onClick={() => setRows([...rows, { label: '', amount: '' }])}
      >
        + Add line
      </button>
      <label className={labelClassName}>
        Notes
        <input
          className={inputClassName}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          className={buttonPrimaryClassName}
          disabled={busy}
          onClick={save}
        >
          Save
        </button>
        <button
          type="button"
          className={buttonSecondaryClassName}
          onClick={onDone}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

function LeaveDays({ data }: { data: PayrollPageData }) {
  const router = useRouter()
  const [date, setDate] = useState(data.period.start_date)
  const [employeeId, setEmployeeId] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const isDraft = data.period.status === 'draft'
  const leaves = data.dayMarks.filter((m) => m.kind === 'leave')

  async function add() {
    setBusy(true)
    setError(null)
    try {
      await saveDayMark({
        data: {
          markDate: date,
          kind: 'leave',
          employeeId,
          note: note.trim() || null,
        },
      })
      setNote('')
      await router.invalidate()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    try {
      await deleteDayMark({ data: { id } })
      await router.invalidate()
    } catch (err) {
      setError(getErrorMessage(err))
    }
  }

  return (
    <Card className="p-4">
      <h2 className="text-sm font-semibold text-neutral-900">
        Leave this period
      </h2>
      <p className="mt-1 text-xs text-neutral-500">
        Monthly staff aren’t marked absent on these days. Press Re-compute after
        changes.
      </p>
      {leaves.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {leaves.map((m) => (
            <li key={m.id} className="flex items-center gap-2">
              <span>{formatManilaDate(m.mark_date)}</span>
              <span className="text-neutral-600">
                {m.employeeName ?? 'Everyone'}
                {m.note ? ` · ${m.note}` : ''}
              </span>
              {isDraft && (
                <button
                  type="button"
                  className="text-xs text-red-600"
                  onClick={() => remove(m.id)}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {isDraft && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className={labelClassName}>
            Date
            <input
              type="date"
              min={data.period.start_date}
              max={data.period.end_date}
              className={inputClassName}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <label className={labelClassName}>
            Staff
            <select
              className={inputClassName}
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
            >
              <option value="">Choose…</option>
              {data.employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.full_name}
                </option>
              ))}
            </select>
          </label>
          <label className={labelClassName}>
            Note
            <input
              className={inputClassName}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <button
            type="button"
            className={buttonSecondaryClassName}
            disabled={busy || !employeeId}
            onClick={add}
          >
            Add
          </button>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </Card>
  )
}
