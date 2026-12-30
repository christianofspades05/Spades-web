import { useEffect, useState } from 'react'
import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight, Coffee, LogIn, LogOut } from 'lucide-react'
import { z } from 'zod'
import {
  clockIn,
  clockOut,
  createAttendancePhotoUpload,
  endBreak,
  getMyAttendance,
  startBreak,
} from '#/server/admin/attendance'
import { getSupabaseBrowserClient } from '#/lib/supabase/client'
import { ATTENDANCE_PHOTO_BUCKET } from '#/lib/payroll/photos'
import { SelfieCapture } from '#/components/admin/SelfieCapture'
import { getErrorMessage } from '#/lib/utils/errors'
import type { MyDay } from '#/server/admin/attendance'
import { formatCentsAsPHP } from '#/lib/utils/money'
import {
  formatManilaDate,
  formatManilaTime,
  formatMinutes,
  formatPeriod,
} from '#/lib/payroll/format'
import {
  ATTENDANCE_PAGE_CLASS,
  AttendanceTabs,
} from '#/components/admin/AttendanceTabs'
import { Badge } from '#/components/admin/Badge'
import { Card } from '#/components/admin/Card'
import { PageHeader } from '#/components/admin/PageHeader'

export const Route = createFileRoute('/admin/attendance/')({
  validateSearch: z.object({
    /** Start date of an earlier pay period to look at. */
    period: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => getMyAttendance({ data: { period: deps.period } }),
  component: MyTimePage,
})

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

const manilaClock = (ms: number) =>
  new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(ms))

const manilaToday = (ms: number) =>
  new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date(ms))

function MyTimePage() {
  const data = Route.useLoaderData()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const now = useNow(15_000)

  const [cameraOpen, setCameraOpen] = useState(false)
  const [cameraError, setCameraError] = useState<string | null>(null)

  // Clocking in and clocking out both need a selfie first.
  function openCamera() {
    setCameraError(null)
    setCameraOpen(true)
  }

  async function submitWithPhoto(photo: Blob) {
    setBusy(true)
    setCameraError(null)
    try {
      const { path, token } = await createAttendancePhotoUpload()
      const { error: uploadError } = await getSupabaseBrowserClient()
        .storage.from(ATTENDANCE_PHOTO_BUCKET)
        .uploadToSignedUrl(path, token, photo, { contentType: 'image/jpeg' })
      if (uploadError) throw uploadError
      if (data.openShift) await clockOut({ data: { photoPath: path } })
      else await clockIn({ data: { photoPath: path } })
      setCameraOpen(false)
      await router.invalidate()
    } catch (err) {
      setCameraError(getErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const [breakError, setBreakError] = useState<string | null>(null)

  async function toggleBreak() {
    setBusy(true)
    setBreakError(null)
    try {
      if (data.openShift?.break_started_at) await endBreak()
      else await startBreak()
      await router.invalidate()
    } catch (err) {
      setBreakError(getErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const onShift = !!data.openShift
  const breakStart = data.openShift?.break_started_at ?? null
  const onBreak = breakStart !== null
  const breakSoFar = breakStart
    ? (now - new Date(breakStart).getTime()) / 60_000
    : 0
  // Time on shift so far, less breaks taken with the Break button.
  const liveMinutes = data.openShift
    ? Math.max(
        0,
        (now - new Date(data.openShift.clock_in_at).getTime()) / 60_000 -
          (data.openShift.break_minutes ?? 0) -
          breakSoFar,
      )
    : 0
  const firstName = data.employee?.full_name.split(' ')[0]

  return (
    <div className={ATTENDANCE_PAGE_CLASS}>
      {cameraOpen && (
        <SelfieCapture
          mode={data.openShift ? 'out' : 'in'}
          busy={busy}
          error={cameraError}
          onConfirm={submitWithPhoto}
          onCancel={() => setCameraOpen(false)}
        />
      )}
      <div className="hidden md:block">
        <PageHeader
          title="Attendance & Payroll"
          subtitle={`This pay period: ${formatPeriod(data.period.start, data.period.end)}`}
        />
      </div>
      <AttendanceTabs active="mine" isOwner={data.canManagePayroll} />

      {!data.employee ? (
        <Card className="p-6">
          <p className="text-sm text-neutral-700">
            Your login isn’t set up for attendance yet. Ask the owner to add you
            on the Pay Rates tab.
          </p>
        </Card>
      ) : (
        <div className="mx-auto flex max-w-xl flex-col gap-4">
          {/* Clock card — on phones this is the whole screen's focus. */}
          <div
            className={`rounded-3xl p-6 text-center shadow-sm md:p-8 ${
              onShift
                ? 'bg-neutral-950 text-white'
                : 'border border-neutral-200 bg-white text-neutral-900'
            }`}
          >
            <p
              className={`text-sm ${onShift ? 'text-neutral-400' : 'text-neutral-500'}`}
            >
              {firstName ? `Hi, ${firstName} · ` : ''}
              {manilaToday(now)}
            </p>
            <p className="mt-2 text-5xl font-semibold tracking-tight tabular-nums md:text-6xl">
              {manilaClock(now)}
            </p>
            <div className="mt-3 flex justify-center">
              <span
                className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ${
                  onBreak
                    ? 'bg-amber-400/15 text-amber-300'
                    : onShift
                      ? 'bg-green-500/15 text-green-400'
                      : 'bg-neutral-100 text-neutral-600'
                }`}
              >
                <span
                  className={`size-2 rounded-full ${
                    onBreak
                      ? 'animate-pulse bg-amber-300'
                      : onShift
                        ? 'animate-pulse bg-green-400'
                        : 'bg-neutral-400'
                  }`}
                />
                {onBreak
                  ? `On break since ${formatManilaTime(breakStart)}`
                  : onShift
                    ? `On shift since ${formatManilaTime(data.openShift!.clock_in_at)}`
                    : 'Not clocked in'}
              </span>
            </div>
            {onShift && (
              <p className="mt-2 text-sm text-neutral-400">
                {onBreak
                  ? `Break ${formatMinutes(breakSoFar)} so far · worked ${formatMinutes(liveMinutes)}`
                  : `${formatMinutes(liveMinutes)} worked so far`}
                {!onBreak && (data.openShift!.break_minutes ?? 0) > 0
                  ? ` · break ${formatMinutes(data.openShift!.break_minutes!)}`
                  : ''}
              </p>
            )}

            {onShift ? (
              <div className="mt-6 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={toggleBreak}
                  disabled={busy || !data.employee.is_active}
                  className="flex h-20 items-center justify-center gap-2 rounded-2xl bg-amber-500 text-lg font-semibold text-neutral-950 shadow-md transition hover:bg-amber-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? (
                    '…'
                  ) : (
                    <>
                      <Coffee size={22} /> {onBreak ? 'End Break' : 'Break'}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={openCamera}
                  disabled={busy || !data.employee.is_active}
                  className="flex h-20 items-center justify-center gap-2 rounded-2xl bg-red-600 text-lg font-semibold text-white shadow-md transition hover:bg-red-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? (
                    '…'
                  ) : (
                    <>
                      <LogOut size={22} /> Clock Out
                    </>
                  )}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={openCamera}
                disabled={busy || !data.employee.is_active}
                className="mt-6 flex h-20 w-full items-center justify-center gap-3 rounded-2xl bg-green-600 text-xl font-semibold text-white shadow-md transition hover:bg-green-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? (
                  '…'
                ) : (
                  <>
                    <LogIn size={24} /> Clock In
                  </>
                )}
              </button>
            )}
            {breakError && (
              <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                {breakError}
              </p>
            )}
            {data.employee.is_active && (
              <p
                className={`mt-3 text-xs ${onShift ? 'text-neutral-400' : 'text-neutral-500'}`}
              >
                {onShift
                  ? onBreak
                    ? 'Tap End Break when you’re back. Clocking out also ends your break.'
                    : 'Tap Break when you step out. Clocking out needs a quick selfie.'
                  : 'You’ll take a quick selfie to clock in.'}
              </p>
            )}
            {!data.employee.is_active && (
              <p className="mt-3 text-sm text-neutral-500">
                Your attendance is turned off.
              </p>
            )}
          </div>

          <section>
            <div className="mb-2 flex items-center justify-between gap-2 px-1">
              <div>
                <h2 className="text-sm font-semibold text-neutral-900">
                  Attendance &amp; pay
                </h2>
                <p className="text-xs text-neutral-500">
                  {formatPeriod(data.period.start, data.period.end)}
                  {data.isCurrentPeriod ? ' · this period' : ''}
                </p>
              </div>
              <div className="flex items-center gap-1">
                {data.previousPeriodStart ? (
                  <Link
                    to="/admin/attendance"
                    search={{ period: data.previousPeriodStart }}
                    aria-label="Earlier period"
                    className="flex size-9 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-700"
                  >
                    <ChevronLeft size={18} />
                  </Link>
                ) : null}
                {!data.isCurrentPeriod && (
                  <Link
                    to="/admin/attendance"
                    search={{
                      period: nextPeriodStart(data.period.end),
                    }}
                    aria-label="Later period"
                    className="flex size-9 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-700"
                  >
                    <ChevronRight size={18} />
                  </Link>
                )}
              </div>
            </div>

            {data.days.length === 0 ? (
              <Card className="p-4 text-sm text-neutral-500">
                No attendance yet this period.
              </Card>
            ) : (
              <Card className="divide-y divide-neutral-100">
                {data.days.map((d) => (
                  <DayRow key={d.date} day={d} />
                ))}
                <div className="flex items-center justify-between gap-3 bg-neutral-50 px-4 py-4">
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">
                      Total
                    </p>
                    <p className="text-xs text-neutral-500">
                      {formatMinutes(
                        data.days.reduce((s, d) => s + d.workedMinutes, 0),
                      )}{' '}
                      worked · {daysLabel(data.days)}
                    </p>
                  </div>
                  <p className="text-xl font-semibold text-neutral-900">
                    {formatCentsAsPHP(data.periodEarnedCents)}
                  </p>
                </div>
              </Card>
            )}
            <p className="mt-2 px-1 text-xs text-neutral-400">
              Estimate from your hours. Your final pay for the period (with any
              bonuses or deductions) is set by the owner on payday.
            </p>
          </section>

          {data.payslips.length > 0 && (
            <section>
              <h2 className="mb-2 px-1 text-sm font-semibold text-neutral-900">
                My pay
              </h2>
              <Card className="divide-y divide-neutral-100">
                {data.payslips.map((p) => (
                  <div
                    key={p.periodStart}
                    className="flex items-center justify-between gap-3 px-4 py-3"
                  >
                    <div>
                      <p className="text-sm font-medium text-neutral-900">
                        {formatPeriod(p.periodStart, p.periodEnd)}
                      </p>
                      <Badge tone={p.status === 'paid' ? 'success' : 'info'}>
                        {p.status === 'paid' ? 'Paid' : 'Finalized'}
                      </Badge>
                    </div>
                    <p className="text-base font-semibold">
                      {formatCentsAsPHP(p.netPayCents)}
                    </p>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </div>
      )}
    </div>
  )
}

function nextPeriodStart(periodEnd: string): string {
  const d = new Date(`${periodEnd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

const STATUS_BADGE: Partial<
  Record<
    MyDay['status'],
    { label: string; tone: 'warning' | 'neutral' | 'info' | 'critical' }
  >
> = {
  absent: { label: 'Absent', tone: 'critical' },
  holiday: { label: 'Holiday', tone: 'info' },
  leave: { label: 'Leave', tone: 'info' },
  worked_day_off: { label: 'Day off', tone: 'neutral' },
  no_rate: { label: 'No pay rate yet', tone: 'warning' },
}

function DayRow({ day }: { day: MyDay }) {
  const badge = STATUS_BADGE[day.status]
  const stillOpen = day.shifts.some((s) => !s.clockOutAt)
  return (
    <div className="flex items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-neutral-900">
          {formatManilaDate(day.date)}
        </p>
        {day.shifts.map((s) => (
          <p key={s.id} className="text-sm text-neutral-500">
            {formatManilaTime(s.clockInAt)} –{' '}
            {s.clockOutAt ? formatManilaTime(s.clockOutAt) : 'now'}
            {s.onBreak
              ? ' · on break'
              : s.breakMinutes
                ? ` · break ${formatMinutes(s.breakMinutes)}`
                : ''}
          </p>
        ))}
        {(badge ||
          day.isHoliday ||
          day.lateMinutes > 0 ||
          day.undertimeMinutes > 0 ||
          day.overtimeMinutes > 0 ||
          day.shifts.some((s) => s.edited)) && (
          <div className="mt-1 flex flex-wrap gap-1">
            {badge && <Badge tone={badge.tone}>{badge.label}</Badge>}
            {day.isHoliday && day.status !== 'holiday' && (
              <Badge tone="info">
                Holiday
                {day.holidayCents > 0
                  ? ` +${formatCentsAsPHP(day.holidayCents)}`
                  : ''}
              </Badge>
            )}
            {day.lateMinutes > 0 && (
              <Badge tone="warning">Late {day.lateMinutes}m</Badge>
            )}
            {day.undertimeMinutes > 0 && (
              <Badge tone="warning">
                Short {formatMinutes(day.undertimeMinutes)}
              </Badge>
            )}
            {day.overtimeMinutes > 0 && (
              <Badge tone="success">
                OT {formatMinutes(day.overtimeMinutes)}
              </Badge>
            )}
            {day.shifts.some((s) => s.edited) && (
              <Badge tone="neutral">Edited</Badge>
            )}
          </div>
        )}
      </div>
      <div className="shrink-0 text-right">
        <p className="text-sm font-semibold text-neutral-900">
          {formatCentsAsPHP(day.earnedCents)}
        </p>
        <p className="text-xs text-neutral-500">
          {stillOpen && day.workedMinutes === 0
            ? 'On shift'
            : day.workedMinutes > 0
              ? formatMinutes(day.workedMinutes)
              : ''}
        </p>
      </div>
    </div>
  )
}

function daysLabel(days: MyDay[]): string {
  const n = days.filter(
    (d) => d.status === 'worked' || d.status === 'worked_day_off',
  ).length
  return `${n} ${n === 1 ? 'day' : 'days'}`
}
