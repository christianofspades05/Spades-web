import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Card } from '#/components/admin/Card'
import { inputClassName } from '#/components/admin/ui'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { storeLocalDateKey } from '#/lib/utils/date-range'
import {
  filterParcels,
  filterParcelsByKind,
  groupParcelsByDate,
  isIssueOutcome,
  isLegacyParcelCheck,
  isParcelSettled,
  matchesParcelSearch,
  parcelOutcomeFromItems,
  progressByDay,
  RETURNED_PARCEL_VIDEO_RETENTION_DAYS,
  shiftDateKey,
  summarizeParcels,
} from '#/lib/admin/returned-items'
import type {
  ReturnedItemOutcome,
  ReturnedItemsFilter,
  ReturnedParcel,
  ReturnedParcelItem,
  ReturnedParcelKindFilter,
  ReturnedParcelOutcome,
  ReturnedParcelVideo,
} from '#/lib/admin/returned-items'
import {
  getReturnedItems,
  scanReturnedParcel,
  setReturnedItemCheck,
  setReturnedParcelCheck,
} from '#/server/admin/returned-items'
import type { OrderSource } from '#/types/entities'
import { getReturnedParcelVideoUrl } from '#/server/admin/returned-parcel-videos'
import {
  UnboxingPanel,
  formatDuration,
  useUnboxingRecorder,
  useUnboxingVideoSetting,
} from './UnboxingRecorder'

const SOURCE_LABELS: Record<OrderSource, string> = {
  storefront: 'Online Store',
  admin: 'Admin',
  tiktok_shop: 'TikTok Shop',
  shopee: 'Shopee',
  lazada: 'Lazada',
}

const CHANNEL_TAB_ORDER: OrderSource[] = [
  'tiktok_shop',
  'shopee',
  'storefront',
  'lazada',
]
const ALWAYS_SHOWN_CHANNELS = new Set<OrderSource>([
  'tiktok_shop',
  'shopee',
  'storefront',
])

/** Days shown in the recent-days strip, today included. */
const RECENT_DAYS = 14

const MISSING_DAY_OPTIONS = [7, 14, 30] as const
type MissingDays = (typeof MISSING_DAY_OPTIONS)[number]

function todayKey(): string {
  return storeLocalDateKey(new Date().toISOString())
}

function formatDay(dateKey: string): string {
  return new Date(`${dateKey}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Manila',
  })
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong'
}

export function ReturnedItemsTab({
  channel,
  onChannelChange,
}: {
  channel: OrderSource | undefined
  /** Quick channel tabs; without it they're hidden. */
  onChannelChange?: (channel: OrderSource | undefined) => void
}) {
  const [mode, setMode] = useState<'day' | 'missing'>('day')
  const [date, setDate] = useState(todayKey)
  const [missingDays, setMissingDays] = useState<MissingDays>(14)
  const [filter, setFilter] = useState<ReturnedItemsFilter>('all')
  const [kind, setKind] = useState<ReturnedParcelKindFilter>('all')
  const [search, setSearch] = useState('')
  const [parcels, setParcels] = useState<ReturnedParcel[]>([])
  const [checksAvailable, setChecksAvailable] = useState(true)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [scanValue, setScanValue] = useState('')
  const [scanning, setScanning] = useState(false)
  const [scanMessage, setScanMessage] = useState<{
    tone: 'ok' | 'warn'
    text: string
  } | null>(null)
  const scanInput = useRef<HTMLInputElement>(null)
  const requestId = useRef(0)

  // Unboxing video: scanning a parcel starts the webcam; it stops once
  // every item in that parcel is checked.
  const [videoOn, setVideoOn] = useUnboxingVideoSetting()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const recorder = useUnboxingRecorder({
    canvasRef,
    onSaved: (key, video) => {
      const add = (list: ReturnedParcel[]) =>
        list.map((p) =>
          p.key === key ? { ...p, videos: [video, ...(p.videos ?? [])] } : p,
        )
      setParcels(add)
      setRecent((prev) => (prev ? add(prev) : prev))
    },
  })
  function recordParcel(
    parcel: Pick<ReturnedParcel, 'key' | 'orderId' | 'kind' | 'orderNumber'>,
    trackingNumber: string | null,
  ) {
    sawUnchecked.current = false
    void recorder.start({
      key: parcel.key,
      orderId: parcel.orderId,
      kind: parcel.kind,
      orderNumber: parcel.orderNumber,
      trackingNumber,
    })
  }
  // Auto-stop only after the parcel was seen with an unchecked item, so a
  // re-scan of an already-checked parcel still records until Stop.
  const sawUnchecked = useRef(false)

  const today = todayKey()
  const range =
    mode === 'day'
      ? { from: date, to: date }
      : { from: shiftDateKey(today, -(missingDays - 1)), to: today }

  useEffect(() => {
    const id = ++requestId.current
    setLoading(true)
    setLoadError(null)
    getReturnedItems({ data: range })
      .then((result) => {
        if (id !== requestId.current) return
        setParcels(result.parcels)
        setChecksAvailable(result.checksAvailable)
      })
      .catch((err: unknown) => {
        if (id !== requestId.current) return
        setLoadError(errorMessage(err))
        setParcels([])
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false)
      })
    // range is derived from from/to only.
  }, [range.from, range.to, reload])

  // The recent-days strip: every parcel of the last two weeks, so staff see
  // at a glance which earlier days still have unchecked parcels.
  const [recent, setRecent] = useState<ReturnedParcel[] | null>(null)
  const recentFrom = shiftDateKey(today, -(RECENT_DAYS - 1))
  useEffect(() => {
    let cancelled = false
    getReturnedItems({ data: { from: recentFrom, to: today } })
      .then((result) => {
        if (!cancelled) setRecent(result.parcels)
      })
      .catch(() => {
        if (!cancelled) setRecent(null)
      })
    return () => {
      cancelled = true
    }
  }, [recentFrom, today, reload])
  const recentDays = useMemo(() => {
    const keys = Array.from({ length: RECENT_DAYS }, (_, i) =>
      shiftDateKey(today, -i),
    )
    const list = recent ?? []
    return progressByDay(
      channel ? list.filter((p) => p.source === channel) : list,
      keys,
    )
  }, [recent, channel, today])

  async function submitScan() {
    const value = scanValue.trim()
    if (!value || scanning) return
    setScanning(true)
    setScanMessage(null)
    try {
      const result = await scanReturnedParcel({
        data: { trackingNumber: value },
      })
      if (result.status === 'not_listed') {
        setScanMessage({ tone: 'warn', text: result.message })
      } else {
        if (videoOn) {
          const [kindPart, orderId] = result.parcelKey.split(':')
          recordParcel(
            {
              key: result.parcelKey,
              orderId,
              kind: kindPart as ReturnedParcel['kind'],
              orderNumber: result.orderNumber,
            },
            value,
          )
        }
        // Show that parcel's day, narrowed to it, ready to check.
        setMode('day')
        setDate(result.dateKey)
        setKind('all')
        setFilter('all')
        setSearch(result.orderNumber)
        setReload((n) => n + 1)
        setScanMessage({
          tone: 'ok',
          text:
            result.status === 'added'
              ? `Added ${result.orderNumber} to today's list. Check each item below.`
              : `${result.orderNumber} is on the ${formatDay(result.dateKey)} list.`,
        })
      }
      setScanValue('')
    } catch (err) {
      setScanMessage({ tone: 'warn', text: errorMessage(err) })
    } finally {
      setScanning(false)
      scanInput.current?.focus()
    }
  }

  // While another day loads, show nothing rather than the previous day's
  // parcels under the new date.
  const inChannel = useMemo(() => {
    if (loading) return []
    return channel ? parcels.filter((p) => p.source === channel) : parcels
  }, [parcels, channel, loading])
  // Quick channel tabs: checked/expected for the day across every channel.
  const channelTabs = useMemo(() => {
    const loaded = loading ? [] : parcels
    const tally = (list: ReturnedParcel[]) => ({
      expected: list.length,
      checked: list.filter((p) => isParcelSettled(p)).length,
    })
    const tabs: {
      key: OrderSource | undefined
      label: string
      expected: number
      checked: number
    }[] = [{ key: undefined, label: 'All channels', ...tally(loaded) }]
    for (const source of CHANNEL_TAB_ORDER) {
      const list = loaded.filter((p) => p.source === source)
      // Lazada only when it has parcels that day.
      if (list.length === 0 && !ALWAYS_SHOWN_CHANNELS.has(source)) continue
      tabs.push({ key: source, label: SOURCE_LABELS[source], ...tally(list) })
    }
    return tabs
  }, [parcels, loading])
  const kindCounts = {
    all: inChannel.length,
    buyer_return: inChannel.filter((p) => p.kind === 'buyer_return').length,
    rts: inChannel.filter((p) => p.kind === 'rts').length,
  }
  // Return type narrows the totals like the page's channel filter does;
  // search only narrows the list, so the totals stay the day's checklist.
  const inKind = filterParcelsByKind(inChannel, kind)
  const summary = summarizeParcels(inKind)
  const effectiveFilter: ReturnedItemsFilter =
    mode === 'missing' ? 'missing' : filter
  const visible = filterParcels(inKind, effectiveFilter).filter((p) =>
    matchesParcelSearch(p, search),
  )
  const groups = groupParcelsByDate(visible)

  const recordingKey =
    recorder.status === 'recording' || recorder.status === 'starting'
      ? (recorder.target?.key ?? null)
      : null
  useEffect(() => {
    if (!recordingKey || loading) return
    const parcel = parcels.find((p) => p.key === recordingKey)
    if (!parcel) return
    if (!isParcelSettled(parcel)) {
      sawUnchecked.current = true
    } else if (sawUnchecked.current && recorder.status === 'recording') {
      sawUnchecked.current = false
      void recorder.stop()
    }
  }, [parcels, recordingKey, loading, recorder])

  function updateParcel(
    key: string,
    patch: Partial<Pick<ReturnedParcel, 'check' | 'items'>>,
  ) {
    setParcels((prev) =>
      prev.map((p) => (p.key === key ? { ...p, ...patch } : p)),
    )
    setRecent((prev) =>
      prev ? prev.map((p) => (p.key === key ? { ...p, ...patch } : p)) : prev,
    )
  }

  return (
    <div>
      <p className="mb-4 text-sm text-neutral-500">
        Every parcel that came back on a day: TikTok Shop and Shopee returns the
        platform completed, failed deliveries, and Online Store parcels you scan
        in below. Tick each item as you unpack it: it goes straight back into
        stock. Use <span className="font-medium text-neutral-700">Missing</span>{' '}
        or <span className="font-medium text-neutral-700">Different</span> on an
        item that isn't right. Parcels with unchecked items stay on the Missing
        list to follow up with the courier or platform.
      </p>

      <UnboxingPanel recorder={recorder} canvasRef={canvasRef} />

      {!checksAvailable && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Ticks can't be saved yet: the database update for this checklist
          (migration 0164) hasn't been applied.
        </div>
      )}

      {/* Controls */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="flex rounded-full border border-neutral-200 bg-white p-0.5 text-sm">
          {(
            [
              { key: 'day', label: 'By day' },
              { key: 'missing', label: 'Missing, past days' },
            ] as const
          ).map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => setMode(m.key)}
              className={`flex-1 rounded-full px-3 py-2 font-medium sm:flex-none ${
                mode === m.key
                  ? 'bg-neutral-900 text-white'
                  : 'text-neutral-600 hover:bg-neutral-50'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {mode === 'day' ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Previous day"
              onClick={() => setDate((d) => shiftDateKey(d, -1))}
              className="h-10 w-10 shrink-0 rounded-md border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
            >
              ‹
            </button>
            <input
              type="date"
              aria-label="Return date"
              value={date}
              max={today}
              onChange={(e) => e.target.value && setDate(e.target.value)}
              className={`${inputClassName} h-10 min-w-0 flex-1 sm:flex-none`}
            />
            <button
              type="button"
              aria-label="Next day"
              disabled={date >= today}
              onClick={() => setDate((d) => shiftDateKey(d, 1))}
              className="h-10 w-10 shrink-0 rounded-md border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50 disabled:opacity-40"
            >
              ›
            </button>
            {date !== today && (
              <button
                type="button"
                onClick={() => setDate(today)}
                className="h-10 shrink-0 rounded-md px-2 text-sm font-medium text-neutral-600 hover:text-neutral-900"
              >
                Today
              </button>
            )}
          </div>
        ) : (
          <label className="flex items-center gap-2 text-sm text-neutral-600">
            Last
            <select
              value={missingDays}
              onChange={(e) =>
                setMissingDays(Number(e.target.value) as MissingDays)
              }
              className={`${inputClassName} h-10`}
            >
              {MISSING_DAY_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <RecentDaysStrip
        days={recentDays}
        loading={recent === null}
        today={today}
        selected={mode === 'day' ? date : null}
        onSelect={(d) => {
          setMode('day')
          setDate(d)
        }}
      />

      {onChannelChange && (
        <div
          className="-mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1"
          role="group"
          aria-label="Channel"
        >
          {channelTabs.map((t) => {
            const active = channel === t.key
            const open = t.checked < t.expected
            return (
              <button
                key={t.key ?? 'all'}
                type="button"
                aria-pressed={active}
                onClick={() => onChannelChange(t.key)}
                className={`flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap ${
                  active
                    ? 'border-neutral-900 bg-neutral-900 text-white'
                    : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'
                }`}
              >
                {t.label}
                <span
                  className={`rounded-full px-1.5 text-xs tabular-nums ${
                    active
                      ? 'bg-white/20 text-white'
                      : loading || t.expected === 0
                        ? 'text-neutral-400'
                        : open
                          ? 'bg-red-50 text-red-700'
                          : 'bg-emerald-50 text-emerald-700'
                  }`}
                >
                  {loading ? '…' : `${t.checked}/${t.expected}`}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {/* Totals */}
      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        <Card className="p-3 sm:p-5">
          <p className="text-xs text-neutral-500">
            Expected
            {mode === 'missing'
              ? ` (${missingDays} days)`
              : date === today
                ? ' today'
                : ''}
          </p>
          <p className="mt-1 text-xl font-semibold text-neutral-900">
            {loading ? '…' : summary.expected}
          </p>
        </Card>
        <Card className="p-3 sm:p-5">
          <p className="text-xs text-neutral-500">Checked</p>
          <p className="mt-1 text-xl font-semibold text-emerald-600">
            {loading ? '…' : summary.checked}
          </p>
          {!loading && summary.missingItems + summary.wrongItems > 0 && (
            <p className="mt-0.5 text-[11px] text-amber-700">
              {summary.missingItems + summary.wrongItems} with issues
            </p>
          )}
          {!loading && summary.noParcel > 0 && (
            <p className="mt-0.5 text-[11px] text-neutral-400">
              {summary.noParcel} no parcel
            </p>
          )}
        </Card>
        <button
          type="button"
          onClick={() => mode === 'day' && setFilter('missing')}
          className="text-left"
        >
          <Card className="h-full p-3 sm:p-5">
            <p className="text-xs text-neutral-500">Still missing</p>
            <p
              className={`mt-1 text-xl font-semibold ${
                summary.missing > 0 ? 'text-red-600' : 'text-neutral-900'
              }`}
            >
              {loading ? '…' : summary.missing}
            </p>
            {summary.missingValueCents > 0 && (
              <p className="mt-0.5 text-[11px] text-neutral-400">
                {formatCentsAsPHP(summary.missingValueCents)}
              </p>
            )}
          </Card>
        </button>
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order, tracking, customer, item"
            aria-label="Search returned parcels"
            enterKeyHint="search"
            className={`${inputClassName} h-10 w-full`}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { key: 'all', label: 'All types' },
              { key: 'buyer_return', label: 'Buyer return' },
              { key: 'rts', label: 'Failed delivery' },
            ] as const
          ).map((k) => (
            <button
              key={k.key}
              type="button"
              aria-pressed={kind === k.key}
              onClick={() => setKind(k.key)}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap ${
                kind === k.key
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
              }`}
            >
              {k.label}{' '}
              <span className="opacity-60">
                {loading ? '' : kindCounts[k.key]}
              </span>
            </button>
          ))}
        </div>
      </div>

      {mode === 'day' && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {(
            [
              { key: 'all', label: 'All', count: summary.expected },
              { key: 'missing', label: 'Missing', count: summary.missing },
              { key: 'received', label: 'Checked', count: summary.checked },
              {
                key: 'issues',
                label: 'Issues',
                count: summary.missingItems + summary.wrongItems,
              },
            ] as const
          ).map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`rounded-full border px-3 py-1.5 text-sm font-medium ${
                filter === f.key
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
              }`}
            >
              {f.label} <span className="opacity-60">{f.count}</span>
            </button>
          ))}
        </div>
      )}

      <form
        className="mt-3 rounded-lg border border-neutral-200 bg-white p-3"
        onSubmit={(e) => {
          e.preventDefault()
          void submitScan()
        }}
      >
        <label
          htmlFor="returned-scan"
          className="text-xs font-medium text-neutral-700"
        >
          Scan a returned parcel's tracking number
        </label>
        <div className="mt-1.5 flex gap-2">
          <input
            id="returned-scan"
            ref={scanInput}
            value={scanValue}
            onChange={(e) => setScanValue(e.target.value)}
            placeholder="e.g. JT0029371439390"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            enterKeyHint="go"
            className={`${inputClassName} h-11 min-w-0 flex-1 font-mono`}
          />
          <button
            type="submit"
            disabled={scanning || !scanValue.trim() || !checksAvailable}
            className="h-11 shrink-0 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50"
          >
            {scanning ? 'Finding…' : 'Find'}
          </button>
        </div>
        <p className="mt-1 text-[11px] text-neutral-500">
          Finds the parcel on any day. One not listed yet goes on today's list:
          an Online Store order (the order isn't cancelled), or a TikTok/Shopee
          return the platform hasn't completed yet. Still accept the parcel in
          Seller Center.
        </p>
        {scanMessage && (
          <p
            role="status"
            className={`mt-1.5 text-sm ${
              scanMessage.tone === 'ok' ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {scanMessage.text}
          </p>
        )}
        <label className="mt-2 flex w-fit cursor-pointer items-center gap-2 text-xs font-medium text-neutral-700">
          <input
            type="checkbox"
            checked={videoOn}
            onChange={(e) => setVideoOn(e.target.checked)}
            className="h-4 w-4 rounded border-neutral-300"
          />
          Record unboxing video when I scan (this PC's webcam)
        </label>
      </form>

      {loading && (
        <p className="mt-6 text-sm text-neutral-400">Loading parcels…</p>
      )}

      {loadError && (
        <p className="mt-4 text-sm text-red-600">
          Couldn't load returned items: {loadError}
        </p>
      )}

      {!loading && !loadError && visible.length === 0 && (
        <p className="mt-6 text-sm text-neutral-400">
          {search.trim()
            ? `No parcels match "${search.trim()}".`
            : mode === 'missing'
              ? `Nothing missing in the last ${missingDays} days.`
              : summary.expected === 0
                ? 'No returned parcels for this day.'
                : filter === 'missing'
                  ? 'Every parcel for this day has been checked.'
                  : filter === 'issues'
                    ? 'No missing or different items for this day.'
                    : 'No parcels checked yet for this day.'}
        </p>
      )}

      <div className="mt-4 space-y-5">
        {groups.map((group) => (
          <section key={group.dateKey}>
            {(mode === 'missing' || groups.length > 1) && (
              <h3 className="mb-2 text-xs font-semibold tracking-wider text-neutral-500 uppercase">
                {formatDay(group.dateKey)} · {group.parcels.length}{' '}
                {mode === 'missing' ? 'missing' : 'parcels'}
              </h3>
            )}
            <ul className="space-y-2">
              {group.parcels.map((parcel) => (
                <ParcelRow
                  key={parcel.key}
                  parcel={parcel}
                  disabled={!checksAvailable}
                  onSaved={updateParcel}
                  recording={recordingKey === parcel.key}
                  onRecord={() =>
                    recordParcel(
                      parcel,
                      parcel.returnTrackingNumber ?? parcel.trackingNumber,
                    )
                  }
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}

function stripLabel(dateKey: string, today: string): string {
  if (dateKey === today) return 'Today'
  if (dateKey === shiftDateKey(today, -1)) return 'Yesterday'
  return new Date(`${dateKey}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

/** One compact chip per recent day: "checked/expected", red while a day
 *  still has unchecked parcels, green once all are checked. */
function RecentDaysStrip({
  days,
  loading,
  today,
  selected,
  onSelect,
}: {
  days: { dateKey: string; expected: number; checked: number }[]
  loading: boolean
  today: string
  selected: string | null
  onSelect: (dateKey: string) => void
}) {
  const behind = days.filter((d) => d.checked < d.expected)
  return (
    <div className="mb-4">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <p className="text-xs font-medium text-neutral-700">Last 14 days</p>
        {!loading && (
          <p
            className={`text-[11px] ${
              behind.length > 0 ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            {behind.length > 0
              ? `${behind.length} ${behind.length === 1 ? 'day' : 'days'} not finished`
              : 'All days checked'}
          </p>
        )}
      </div>
      <ul
        className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1"
        aria-label="Checked parcels per day"
      >
        {days.map((d) => {
          const done = d.expected > 0 && d.checked === d.expected
          const open = d.checked < d.expected
          const active = selected === d.dateKey
          const label = stripLabel(d.dateKey, today)
          return (
            <li key={d.dateKey} className="shrink-0">
              <button
                type="button"
                onClick={() => onSelect(d.dateKey)}
                aria-pressed={active}
                aria-label={`${formatDay(d.dateKey)}: ${d.checked} of ${d.expected} checked`}
                className={`flex w-[4.5rem] flex-col items-center rounded-md border px-1 py-1 leading-tight ${
                  active
                    ? 'border-neutral-900 ring-1 ring-neutral-900'
                    : 'border-neutral-200'
                } ${open ? 'bg-red-50' : done ? 'bg-emerald-50' : 'bg-white'}`}
              >
                <span className="text-[11px] text-neutral-500">{label}</span>
                <span
                  className={`text-sm font-semibold tabular-nums ${
                    loading
                      ? 'text-neutral-300'
                      : open
                        ? 'text-red-700'
                        : done
                          ? 'text-emerald-700'
                          : 'text-neutral-300'
                  }`}
                >
                  {loading ? '…' : `${d.checked}/${d.expected}`}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

const OUTCOME_LABELS: Record<ReturnedParcelOutcome, string> = {
  received: 'All received',
  missing_items: 'Missing items',
  wrong_items: 'Different items',
  no_parcel: 'No parcel expected',
}

type ItemChange = {
  outcome: ReturnedItemOutcome | null
  quantityMissing?: number
  note?: string | null
}

function ParcelRow({
  parcel,
  disabled,
  onSaved,
  recording,
  onRecord,
}: {
  parcel: ReturnedParcel
  disabled: boolean
  recording: boolean
  onRecord: () => void
  onSaved: (
    key: string,
    patch: Partial<Pick<ReturnedParcel, 'check' | 'items'>>,
  ) => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [noteOpen, setNoteOpen] = useState(false)
  const [noteDraft, setNoteDraft] = useState(parcel.check?.note ?? '')
  const outcome = parcel.check?.outcome ?? null
  const issue = isIssueOutcome(outcome)
  const noParcel = outcome === 'no_parcel'
  const legacy = isLegacyParcelCheck(parcel)
  const matched = parcel.items.filter((i) => i.orderItemId)
  const checkedCount = matched.filter((i) => i.check).length

  async function saveParcel(change: {
    outcome?: ReturnedParcelOutcome | null
    note?: string | null
  }) {
    const previous = parcel.check
    setSaving(true)
    setError(null)
    onSaved(parcel.key, {
      check: {
        outcome: change.outcome !== undefined ? change.outcome : outcome,
        note:
          change.note !== undefined
            ? change.note?.trim() || null
            : (previous?.note ?? null),
        checkedAt: previous?.checkedAt ?? null,
        checkedByName: previous?.checkedByName ?? null,
      },
    })
    try {
      const saved = await setReturnedParcelCheck({
        data: { orderId: parcel.orderId, kind: parcel.kind, ...change },
      })
      onSaved(parcel.key, { check: saved })
      return true
    } catch (err) {
      onSaved(parcel.key, { check: previous })
      setError(errorMessage(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  async function saveItem(index: number, change: ItemChange) {
    const item = parcel.items[index]
    if (!item.orderItemId) return false
    const previousItems = parcel.items
    const previousCheck = parcel.check
    setSaving(true)
    setError(null)
    // Optimistic: staff tick quickly while unpacking.
    const optimisticItems = parcel.items.map((it, i) =>
      i === index
        ? {
            ...it,
            check: change.outcome
              ? {
                  outcome: change.outcome,
                  quantityReceived:
                    change.outcome === 'received'
                      ? it.quantity
                      : change.outcome === 'missing'
                        ? it.quantity - (change.quantityMissing ?? 0)
                        : 0,
                  restockedQuantity: it.check?.restockedQuantity ?? 0,
                  note: change.note ?? null,
                  checkedAt: it.check?.checkedAt ?? new Date().toISOString(),
                  checkedByName: it.check?.checkedByName ?? null,
                }
              : null,
          }
        : it,
    )
    const optimisticOutcome = noParcel
      ? outcome
      : parcelOutcomeFromItems(optimisticItems)
    onSaved(parcel.key, {
      items: optimisticItems,
      check: {
        outcome: optimisticOutcome,
        note: previousCheck?.note ?? null,
        checkedAt: previousCheck?.checkedAt ?? null,
        checkedByName: previousCheck?.checkedByName ?? null,
      },
    })
    try {
      const result = await setReturnedItemCheck({
        data: {
          orderId: parcel.orderId,
          kind: parcel.kind,
          orderItemId: item.orderItemId,
          ...change,
        },
      })
      const resetsMissing =
        change.outcome === 'missing' || item.check?.outcome === 'missing'
      onSaved(parcel.key, {
        items: optimisticItems.map((it, i) =>
          i === index
            ? {
                ...it,
                check: result.item,
                ...(resetsMissing
                  ? { missingQuantity: result.missingQuantity }
                  : {}),
              }
            : it,
        ),
        check: result.parcelCheck,
      })
      return true
    } catch (err) {
      onSaved(parcel.key, { items: previousItems, check: previousCheck })
      setError(errorMessage(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  const chipClass = (active: boolean) =>
    `rounded-md border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 ${
      active
        ? 'border-neutral-900 bg-neutral-900 text-white'
        : 'border-neutral-200 text-neutral-600 hover:bg-neutral-50'
    }`

  return (
    <li>
      <Card
        className={`p-3 sm:p-4 ${
          outcome === 'received'
            ? 'border-emerald-200 bg-emerald-50/40'
            : issue
              ? 'border-amber-200 bg-amber-50/40'
              : noParcel
                ? 'bg-neutral-50'
                : ''
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to="/admin/orders/$orderId"
            params={{ orderId: parcel.orderId }}
            className="font-semibold text-neutral-900 hover:underline"
          >
            {parcel.orderNumber}
          </Link>
          <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-600">
            {SOURCE_LABELS[parcel.source]}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
              parcel.scanned && parcel.kind === 'rts'
                ? 'bg-sky-50 text-sky-700'
                : parcel.kind === 'rts'
                  ? 'bg-orange-50 text-orange-700'
                  : 'bg-purple-50 text-purple-700'
            }`}
          >
            {parcel.kind === 'buyer_return'
              ? parcel.scanned
                ? 'Buyer return · scanned'
                : 'Buyer return'
              : parcel.scanned
                ? 'Scanned in'
                : 'Failed delivery'}
          </span>
          {!noParcel && matched.length > 0 && !legacy && (
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                outcome === 'received'
                  ? 'bg-emerald-100 text-emerald-800'
                  : issue
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-neutral-100 text-neutral-600'
              }`}
            >
              {checkedCount}/{matched.length} checked
            </span>
          )}
          <span className="ml-auto text-sm font-medium text-neutral-900">
            {formatCentsAsPHP(parcel.valueCents)}
          </span>
        </div>

        <p className="mt-0.5 truncate text-sm text-neutral-600">
          {parcel.customerName}
        </p>

        <ul className="mt-2 divide-y divide-neutral-100 rounded-lg border border-neutral-200 bg-white">
          {parcel.items.map((item, i) => (
            <ItemRow
              key={item.orderItemId ?? `unmatched-${i}`}
              item={item}
              orderNumber={parcel.orderNumber}
              disabled={disabled || saving || noParcel}
              onSave={(change) => saveItem(i, change)}
            />
          ))}
          {parcel.items.length === 0 && (
            <li className="px-3 py-2 text-sm text-neutral-400">
              No items on this order
            </li>
          )}
        </ul>

        <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs text-neutral-500 sm:grid-cols-3">
          {parcel.returnTrackingNumber && (
            <div className="min-w-0 sm:col-span-3">
              <dt className="inline">Return tracking: </dt>
              <dd className="inline font-mono break-all text-neutral-900 select-all">
                {parcel.returnTrackingNumber}
              </dd>
              {parcel.returnCarrier && <span> ({parcel.returnCarrier})</span>}
            </div>
          )}
          <div className="min-w-0">
            <dt className="inline">
              {parcel.returnTrackingNumber ? 'Original: ' : 'Tracking: '}
            </dt>
            <dd className="inline font-mono break-all text-neutral-700 select-all">
              {parcel.trackingNumber ?? '—'}
            </dd>
            {parcel.carrier && parcel.trackingNumber && (
              <span> ({parcel.carrier})</span>
            )}
            {parcel.kind === 'buyer_return' &&
              parcel.trackingNumber &&
              !parcel.returnTrackingNumber && <span> · outbound</span>}
          </div>
          <div className="min-w-0 truncate">
            <dt className="inline">Reason: </dt>
            <dd className="inline text-neutral-700">{parcel.reason}</dd>
          </div>
          <div>
            <dt className="inline">
              {parcel.scanned
                ? 'Scanned: '
                : parcel.kind === 'rts'
                  ? 'Marked failed: '
                  : 'Completed: '}
            </dt>
            <dd className="inline text-neutral-700">
              {formatTime(parcel.returnedAt)}
            </dd>
          </div>
        </dl>

        {isParcelSettled(parcel) && parcel.check?.checkedAt && (
          <p
            className={`mt-1.5 text-xs ${
              issue ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {legacy
              ? 'Ticked as a whole parcel (no stock change)'
              : OUTCOME_LABELS[outcome ?? 'received']}
            {parcel.check.checkedByName
              ? ` by ${parcel.check.checkedByName}`
              : ''}{' '}
            · {formatTime(parcel.check.checkedAt)}
          </p>
        )}

        {!noteOpen && parcel.check?.note && (
          <p className="mt-1.5 rounded bg-amber-50 px-2 py-1 text-sm whitespace-pre-wrap text-amber-900">
            {parcel.check.note}
          </p>
        )}

        {noteOpen ? (
          <div className="mt-2">
            <textarea
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              maxLength={1000}
              rows={2}
              placeholder="e.g. box torn, courier says still in transit"
              aria-label={`Note for ${parcel.orderNumber}`}
              className={`${inputClassName} w-full`}
              autoFocus
            />
            <PanelButtons
              saving={saving}
              label="Save note"
              onSave={async () => {
                const ok = await saveParcel({ note: noteDraft })
                if (ok) setNoteOpen(false)
              }}
              onCancel={() => setNoteOpen(false)}
            />
          </div>
        ) : (
          <div className="mt-2 flex flex-wrap gap-2">
            {parcel.kind === 'buyer_return' && (
              <button
                type="button"
                disabled={disabled || saving || (checkedCount > 0 && !noParcel)}
                aria-pressed={noParcel}
                title={
                  checkedCount > 0 && !noParcel
                    ? 'Items are already checked on this parcel'
                    : 'Refund-only: the buyer never shipped anything back'
                }
                onClick={() =>
                  void saveParcel({ outcome: noParcel ? null : 'no_parcel' })
                }
                className={chipClass(noParcel)}
              >
                No parcel (refund only)
              </button>
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setError(null)
                setNoteDraft(parcel.check?.note ?? '')
                setNoteOpen(true)
              }}
              className={chipClass(false)}
            >
              {parcel.check?.note ? 'Edit note' : 'Add note'}
            </button>
            {!noParcel && (
              <button
                type="button"
                disabled={recording}
                onClick={onRecord}
                className={chipClass(recording)}
              >
                {recording ? 'Recording…' : 'Record video'}
              </button>
            )}
          </div>
        )}
        <ParcelVideos videos={parcel.videos ?? []} />

        {error && <p className="mt-1.5 text-xs text-red-600">{error}</p>}
      </Card>
    </li>
  )
}

function isExpired(createdAt: string): boolean {
  const ageDays = (Date.now() - new Date(createdAt).getTime()) / 86_400_000
  return ageDays >= RETURNED_PARCEL_VIDEO_RETENTION_DAYS - 1
}

/** Watch links for the parcel's unboxing videos: kept 30 days when an item
 *  is missing or different, deleted the next day when all came back fine. */
function ParcelVideos({ videos }: { videos: ReturnedParcelVideo[] }) {
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (videos.length === 0) return null
  async function open(video: ReturnedParcelVideo) {
    setOpening(video.id)
    setError(null)
    // Open the tab now (a later window.open after await is blocked as a
    // pop-up), then point it at the signed link.
    const tab = window.open('', '_blank')
    try {
      const { url } = await getReturnedParcelVideoUrl({
        data: { id: video.id },
      })
      if (tab) tab.location.href = url
      else window.location.href = url
    } catch (err) {
      tab?.close()
      setError(errorMessage(err))
    } finally {
      setOpening(null)
    }
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {videos.map((v) => (
        <span key={v.id} className="text-neutral-600">
          {v.deleted ? (
            <span className="text-neutral-400">
              Unboxing video {formatDuration(v.durationSeconds)} (
              {isExpired(v.createdAt)
                ? `deleted after ${RETURNED_PARCEL_VIDEO_RETENTION_DAYS} days`
                : 'deleted: all items came back fine'}
              )
            </span>
          ) : (
            <button
              type="button"
              disabled={opening === v.id}
              onClick={() => void open(v)}
              className="font-medium text-neutral-900 underline underline-offset-2 disabled:opacity-50"
            >
              {opening === v.id
                ? 'Opening…'
                : `▶ Unboxing video ${formatDuration(v.durationSeconds)}`}
            </button>
          )}{' '}
          · {formatTime(v.createdAt)}
          {v.recordedByName && ` · ${v.recordedByName}`}
        </span>
      ))}
      {error && <span className="text-red-600">{error}</span>}
    </div>
  )
}

function itemLabel(item: Pick<ReturnedParcelItem, 'name' | 'variant'>) {
  return item.variant ? `${item.name} ${item.variant}` : item.name
}

function ItemRow({
  item,
  orderNumber,
  disabled,
  onSave,
}: {
  item: ReturnedParcelItem
  orderNumber: string
  disabled: boolean
  onSave: (change: ItemChange) => Promise<boolean>
}) {
  const [panel, setPanel] = useState<'missing' | 'wrong' | null>(null)
  const [missingDraft, setMissingDraft] = useState(item.quantity)
  const [noteDraft, setNoteDraft] = useState('')
  const [hint, setHint] = useState<string | null>(null)
  const check = item.check
  const received = check?.outcome === 'received'
  const canCheck = !!item.orderItemId && !disabled

  function open(next: 'missing' | 'wrong') {
    setMissingDraft(
      check?.outcome === 'missing'
        ? item.quantity - check.quantityReceived
        : item.quantity,
    )
    setNoteDraft(check?.outcome === next ? (check.note ?? '') : '')
    setHint(null)
    setPanel(next)
  }

  return (
    <li
      className={`px-2.5 py-2 ${
        received ? 'bg-emerald-50/60' : check ? 'bg-amber-50/60' : ''
      }`}
    >
      <div className="flex items-start gap-2.5">
        <label
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md border-2 ${
            received
              ? 'border-emerald-600 bg-emerald-600 text-white'
              : check
                ? 'border-amber-500 bg-amber-500 text-white'
                : 'border-neutral-300 bg-white'
          } ${canCheck ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
        >
          <input
            type="checkbox"
            className="sr-only"
            aria-label={`Received ${itemLabel(item)} for ${orderNumber}`}
            checked={received}
            disabled={!canCheck}
            onChange={(e) => {
              setPanel(null)
              void onSave({ outcome: e.target.checked ? 'received' : null })
            }}
          />
          {received && (
            <svg viewBox="0 0 20 20" className="h-5 w-5" aria-hidden="true">
              <path
                d="M4 10.5l4 4 8-9"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
          {check && !received && (
            <span className="text-base font-bold" aria-hidden>
              !
            </span>
          )}
        </label>

        <div className="min-w-0 flex-1">
          <p className="text-sm text-neutral-800">
            <span className="font-medium">{item.quantity}×</span> {item.name}
            {item.variant && (
              <span className="text-neutral-500"> · {item.variant}</span>
            )}
          </p>
          {check ? (
            <p
              className={`text-xs ${
                received ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {check.outcome === 'received'
                ? 'Received'
                : check.outcome === 'missing'
                  ? `${item.quantity - check.quantityReceived} missing`
                  : `Different item: ${check.note ?? ''}`}
              {check.restockedQuantity > 0
                ? ` · ${check.restockedQuantity} back in stock`
                : check.quantityReceived > 0
                  ? ' · already in stock'
                  : ''}
              {check.checkedByName ? ` · ${check.checkedByName}` : ''} ·{' '}
              {formatTime(check.checkedAt)}
            </p>
          ) : item.missingQuantity > 0 ? (
            <p className="text-xs text-red-700">
              {item.missingQuantity} recorded missing
            </p>
          ) : !item.orderItemId ? (
            <p className="text-xs text-neutral-400">
              Not linked to an order line: check it on the order page
            </p>
          ) : null}

          {panel === 'missing' && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {item.quantity > 1 && (
                <span className="flex items-center gap-1 text-xs text-neutral-600">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={item.quantity}
                    aria-label={`Missing ${itemLabel(item)}`}
                    value={missingDraft}
                    onChange={(e) =>
                      setMissingDraft(
                        Math.max(
                          1,
                          Math.min(
                            item.quantity,
                            Math.floor(Number(e.target.value) || 1),
                          ),
                        ),
                      )
                    }
                    className={`${inputClassName} h-9 w-16 text-center`}
                  />
                  of {item.quantity} missing
                </span>
              )}
              <PanelButtons
                saving={disabled}
                label={item.quantity > 1 ? 'Save' : 'Mark missing'}
                onSave={async () => {
                  const ok = await onSave({
                    outcome: 'missing',
                    quantityMissing: missingDraft,
                  })
                  if (ok) setPanel(null)
                }}
                onCancel={() => setPanel(null)}
              />
            </div>
          )}

          {panel === 'wrong' && (
            <div className="mt-1.5">
              {hint && <p className="mb-1 text-xs text-red-600">{hint}</p>}
              <textarea
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                maxLength={1000}
                rows={2}
                placeholder="What came back instead? e.g. black M, not white L"
                aria-label={`What came back instead of ${itemLabel(item)}`}
                className={`${inputClassName} w-full`}
                autoFocus
              />
              <PanelButtons
                saving={disabled}
                label="Save"
                onSave={async () => {
                  if (!noteDraft.trim()) {
                    setHint('Say what came back instead')
                    return
                  }
                  const ok = await onSave({ outcome: 'wrong', note: noteDraft })
                  if (ok) setPanel(null)
                }}
                onCancel={() => setPanel(null)}
              />
            </div>
          )}
        </div>

        {panel === null && item.orderItemId && (
          <div className="flex shrink-0 flex-col gap-1 sm:flex-row">
            {check && !received ? (
              <button
                type="button"
                disabled={!canCheck}
                onClick={() => void onSave({ outcome: null })}
                className="rounded-md px-2 py-1.5 text-xs font-medium text-neutral-500 hover:underline disabled:opacity-50"
              >
                Undo
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={!canCheck}
                  onClick={() => open('missing')}
                  className="rounded-md border border-neutral-200 px-2 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-50"
                >
                  Missing
                </button>
                <button
                  type="button"
                  disabled={!canCheck}
                  onClick={() => open('wrong')}
                  className="rounded-md border border-neutral-200 px-2 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-50"
                >
                  Different
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </li>
  )
}

function PanelButtons({
  saving,
  label,
  onSave,
  onCancel,
}: {
  saving: boolean
  label: string
  onSave: () => void
  onCancel: () => void
}) {
  return (
    <div className="mt-1.5 flex gap-2">
      <button
        type="button"
        disabled={saving}
        onClick={onSave}
        className="rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {label}
      </button>
      <button
        type="button"
        onClick={onCancel}
        className="rounded-md px-3 py-2 text-sm font-medium text-neutral-600"
      >
        Cancel
      </button>
    </div>
  )
}
