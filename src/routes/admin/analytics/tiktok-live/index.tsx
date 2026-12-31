import { Fragment, useEffect, useState } from 'react'
import { z } from 'zod'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { ChevronDown, ChevronRight } from 'lucide-react'
import {
  getTikTokLiveDetail,
  getTikTokLives,
  updateTikTokLives,
} from '#/server/admin/tiktok-lives'
import type { TikTokLiveSummary } from '#/server/admin/tiktok-lives'
import {
  ORDERS_TRACED_SINCE,
  summarizeLiveSales,
} from '#/lib/analytics/tiktok-live-sales'
import {
  LIVE_SESSIONS,
  LIVE_SESSION_IDS,
  placeLive,
} from '#/lib/analytics/live-sessions'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { DATE_RANGE_PRESETS, resolveDateRange } from '#/lib/utils/date-range'
import { Card } from '#/components/admin/Card'
import { LineChart } from '#/components/admin/LineChart'
import { LiveSellerSelect } from '#/components/admin/LiveSellerSelect'
import { LiveTabs } from '#/components/admin/LiveTabs'
import { PageHeader } from '#/components/admin/PageHeader'
import { DateRangePicker } from '#/components/admin/DateRangePicker'
import {
  buttonSecondaryClassName,
  tableCellClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'

const SORTS = {
  newest: 'Newest first',
  tiktok: 'Highest TikTok sales',
  real: 'Highest real sales',
} as const

export const Route = createFileRoute('/admin/analytics/tiktok-live/')({
  validateSearch: z.object({
    range: z.enum(DATE_RANGE_PRESETS).catch('last_30_days'),
    from: z.string().optional(),
    to: z.string().optional(),
    session: z
      .enum([...LIVE_SESSION_IDS, 'custom'])
      .optional()
      .catch(undefined),
  }),
  // Not `session`: switching tabs filters what is already loaded.
  loaderDeps: ({ search: { range, from, to } }) => ({ range, from, to }),
  loader: ({ deps }) =>
    getTikTokLives({
      data: resolveDateRange(deps.range, { from: deps.from, to: deps.to }),
    }),
  component: TikTokLivePage,
})

const phTime = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Date(iso).toLocaleString('en-US', { timeZone: 'Asia/Manila', ...options })

function duration(live: TikTokLiveSummary): string {
  if (!live.endedAt) return ''
  const minutes = Math.round(
    (Date.parse(live.endedAt) - Date.parse(live.startedAt)) / 60_000,
  )
  const hours = Math.floor(minutes / 60)
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`
}

function StatCard({
  label,
  value,
  note,
  tone = 'text-neutral-900',
}: {
  label: string
  value: string
  note?: string
  tone?: string
}) {
  return (
    <Card className="p-5">
      <p className="text-sm font-medium text-neutral-500">{label}</p>
      <p className={`mt-2 text-xl font-semibold whitespace-nowrap ${tone}`}>
        {value}
      </p>
      {note && <p className="mt-1 text-xs text-neutral-500">{note}</p>}
    </Card>
  )
}

function TikTokLivePage() {
  const {
    lives: allLives,
    updatedAt,
    sellers,
    showPayTabs,
  } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const [sort, setSort] = useState<keyof typeof SORTS>('newest')
  const [showEmpty, setShowEmpty] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [updating, setUpdating] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const bySession = [
    ...LIVE_SESSIONS,
    { id: 'custom' as const, label: 'Custom hours' },
  ].map((session) => ({
    ...session,
    lives: allLives.filter(
      (l) => placeLive(l.startedAt, l.endedAt).session === session.id,
    ),
  }))
  const lives =
    bySession.find((s) => s.id === search.session)?.lives ?? allLives
  const totals = summarizeLiveSales(lives)
  const withSales = lives.filter((l) => l.tiktokCents > 0)
  const emptyCount = lives.length - withSales.length
  // The loader already returns newest first.
  const shown = [...(showEmpty ? lives : withSales)]
  if (sort === 'tiktok') shown.sort((a, b) => b.tiktokCents - a.tiktokCents)
  if (sort === 'real')
    shown.sort(
      (a, b) => (b.sales?.realCents ?? -1) - (a.sales?.realCents ?? -1),
    )

  async function handleUpdate() {
    setUpdating(true)
    setMessage(null)
    try {
      const result = await updateTikTokLives()
      if (!result) {
        setMessage("TikTok Shop isn't connected. Connect it under Channels.")
        return
      }
      setMessage(
        [
          `Updated ${result.lives} LIVEs.`,
          result.detailsRemaining > 0 &&
            `${result.detailsRemaining} older LIVEs still need their products loaded. Press Update now again.`,
          result.detailsFailed > 0 &&
            `${result.detailsFailed} couldn't be loaded and will be tried again on the next update.`,
        ]
          .filter(Boolean)
          .join(' '),
      )
      await router.invalidate()
    } catch (err) {
      setMessage(
        err instanceof Error ? err.message : 'Could not update from TikTok.',
      )
    } finally {
      setUpdating(false)
    }
  }

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="TikTok LIVE"
        subtitle="Sales and viewers for every LIVE. TikTok's data runs up to yesterday."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleUpdate}
              disabled={updating}
              className={buttonSecondaryClassName}
            >
              {updating ? 'Updating…' : 'Update now'}
            </button>
            <DateRangePicker
              preset={search.range}
              from={search.from ?? resolveDateRange(search.range, {}).from}
              to={search.to ?? resolveDateRange(search.range, {}).to}
              onChange={(preset, custom) =>
                navigate({
                  search: (prev) => ({
                    ...prev,
                    range: preset,
                    from: custom?.from,
                    to: custom?.to,
                  }),
                })
              }
            />
          </div>
        }
      />

      <LiveTabs active="lives" show={showPayTabs} />

      <p role="status" className="-mt-3 mb-4 text-xs text-neutral-500">
        {message ??
          (updatedAt
            ? `Last updated ${phTime(updatedAt, { dateStyle: 'medium', timeStyle: 'short' })}. Updates by itself every day.`
            : 'Nothing imported yet. Press Update now.')}
      </p>

      <div
        role="group"
        aria-label="LIVE session"
        className="mb-4 flex gap-2 overflow-x-auto pb-1"
      >
        {[
          { id: undefined, label: 'All sessions', lives: allLives },
          ...bySession,
        ].map((tab) => {
          const active = search.session === tab.id
          const count = tab.lives.filter((l) => l.tiktokCents > 0).length
          return (
            <button
              key={tab.label}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setOpenId(null)
                navigate({
                  search: (prev) => ({ ...prev, session: tab.id }),
                  replace: true,
                  resetScroll: false,
                })
              }}
              className={`shrink-0 rounded-lg border px-4 py-2 text-left whitespace-nowrap ${
                active
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-white text-neutral-900 hover:bg-neutral-50'
              }`}
            >
              <span className="block text-sm font-medium">{tab.label}</span>
              <span
                className={`block text-xs ${active ? 'text-neutral-300' : 'text-neutral-500'}`}
              >
                {count} {count === 1 ? 'LIVE' : 'LIVEs'} ·{' '}
                {formatCentsAsPHP(summarizeLiveSales(tab.lives).realCents)} real
              </span>
            </button>
          )
        })}
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="TikTok LIVE sales"
          value={formatCentsAsPHP(totals.tiktokCents)}
          note="TikTok's own figure. Includes cancelled orders."
        />
        <StatCard
          label="Cancelled orders"
          value={
            totals.cancelledCents > 0
              ? `−${formatCentsAsPHP(totals.cancelledCents)}`
              : formatCentsAsPHP(0)
          }
          tone="text-red-600"
          note={
            totals.orders > 0
              ? `${totals.cancelledOrders} of ${totals.orders} LIVE orders (${Math.round((totals.cancelledOrders / totals.orders) * 100)}%)`
              : undefined
          }
        />
        <StatCard
          label="Real LIVE sales"
          value={formatCentsAsPHP(totals.realCents)}
          tone="text-emerald-600"
          note={`${totals.orders - totals.cancelledOrders} orders bought in a LIVE and not cancelled within 3 days.`}
        />
      </div>

      <div className="mt-3 space-y-1 text-xs text-neutral-500">
        {totals.untracedCents > 0 && (
          <p>
            Not in real sales: {formatCentsAsPHP(totals.untracedCents)} that
            TikTok credits to these LIVEs, but no order is marked as bought in
            one. We can't tell how much of it was cancelled.
          </p>
        )}
        {totals.untraceableLives > 0 && (
          <p>
            {totals.untraceableLives} LIVEs before{' '}
            {phTime(`${ORDERS_TRACED_SINCE}T00:00:00+08:00`, {
              dateStyle: 'medium',
            })}{' '}
            only have TikTok's figure, because TikTok didn't mark LIVE orders
            yet.
          </p>
        )}
        <p>
          Real sales are final 3 days after each LIVE. Orders cancelled later,
          failed deliveries and returns are not deducted.
        </p>
      </div>

      <div className="mt-6 mb-3 flex flex-wrap items-center gap-4 text-sm">
        <h2 className="mr-auto font-semibold text-neutral-900">
          {withSales.length} {withSales.length === 1 ? 'LIVE' : 'LIVEs'} with
          sales
        </h2>
        {emptyCount > 0 && (
          <label className="flex items-center gap-2 text-neutral-600">
            <input
              type="checkbox"
              checked={showEmpty}
              onChange={(e) => setShowEmpty(e.target.checked)}
            />
            Show {emptyCount} with no sales
          </label>
        )}
        <select
          aria-label="Sort LIVEs"
          value={sort}
          onChange={(e) => setSort(e.target.value as keyof typeof SORTS)}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm"
        >
          {Object.entries(SORTS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>

      {shown.length === 0 ? (
        <p className="text-sm text-neutral-400">
          No LIVEs here for these dates.
        </p>
      ) : (
        <div className={tableWrapperClassName}>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={tableHeadClassName}>LIVE</th>
                  <th className={tableHeadClassName}>Seller</th>
                  {[
                    'TikTok sales',
                    'Cancelled',
                    'Real sales',
                    'Orders kept',
                    'Viewers',
                    'New followers',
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
                {shown.map((live) => {
                  const open = openId === live.id
                  const Chevron = open ? ChevronDown : ChevronRight
                  const right = `${tableCellClassName} text-right whitespace-nowrap`
                  return (
                    <Fragment key={live.id}>
                      <tr className={tableRowClassName}>
                        <td className={tableCellClassName}>
                          <button
                            type="button"
                            aria-expanded={open}
                            onClick={() => setOpenId(open ? null : live.id)}
                            className="flex min-w-52 items-start gap-2 text-left"
                          >
                            <Chevron
                              size={16}
                              className="mt-0.5 shrink-0 text-neutral-400"
                            />
                            <span>
                              <span className="block font-medium">
                                {live.title || 'Untitled LIVE'}
                              </span>
                              <span className="block text-xs text-neutral-500">
                                {[
                                  phTime(live.startedAt, {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: 'numeric',
                                    minute: '2-digit',
                                  }),
                                  duration(live),
                                  `@${live.username}`,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </span>
                          </button>
                        </td>
                        <td className={tableCellClassName}>
                          {live.seller ? (
                            <LiveSellerSelect
                              slotKey={live.seller.slotKey}
                              sellerId={live.seller.id}
                              sellers={sellers}
                              disabled={!live.seller.canChange}
                            />
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className={right}>
                          {formatCentsAsPHP(live.tiktokCents)}
                        </td>
                        <td className={`${right} text-red-600`}>
                          {live.sales
                            ? formatCentsAsPHP(live.sales.cancelledCents)
                            : '—'}
                        </td>
                        <td className={`${right} font-semibold`}>
                          {live.sales
                            ? formatCentsAsPHP(live.sales.realCents)
                            : '—'}
                        </td>
                        <td className={right}>
                          {live.sales
                            ? `${live.sales.orders - live.sales.cancelledOrders} of ${live.sales.orders}`
                            : '—'}
                        </td>
                        <td className={right}>
                          {live.viewers.toLocaleString('en-US')}
                        </td>
                        <td className={right}>
                          {live.newFollowers.toLocaleString('en-US')}
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={8} className="bg-neutral-50 px-4 py-5">
                            <LiveDetail live={live} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

const BUCKET_MINUTES = 5
const METRICS = { sales: 'Sales', viewers: 'Viewers', comments: 'Comments' }

type Detail = Awaited<ReturnType<typeof getTikTokLiveDetail>>

function LiveDetail({ live }: { live: TikTokLiveSummary }) {
  const [detail, setDetail] = useState<Detail | null>(null)
  const [failed, setFailed] = useState(false)
  const [metric, setMetric] = useState<keyof typeof METRICS>('sales')

  useEffect(() => {
    if (!live.hasDetails) return
    let ignore = false
    getTikTokLiveDetail({ data: { id: live.id } })
      .then((d) => !ignore && setDetail(d))
      .catch(() => !ignore && setFailed(true))
    return () => {
      ignore = true
    }
  }, [live.id, live.hasDetails])

  const stats = (
    <p className="text-sm text-neutral-600">
      Average watch time {live.avgViewSeconds}s ·{' '}
      {live.comments.toLocaleString('en-US')} comments
    </p>
  )

  if (!live.hasDetails) {
    return (
      <>
        {stats}
        <p className="mt-2 text-sm text-neutral-500">
          {live.tiktokCents > 0
            ? "This LIVE's products haven't been loaded yet. Press Update now."
            : 'TikTok gives no product details for LIVEs with no sales.'}
        </p>
      </>
    )
  }
  if (failed) {
    return (
      <p className="text-sm text-red-600">
        Couldn't load this LIVE. Close it and open it again.
      </p>
    )
  }
  if (!detail) return <p className="text-sm text-neutral-500">Loading…</p>

  // One point per 5 minutes: single minutes are mostly zero sales.
  const buckets: { sales: number; viewers: number; comments: number }[] = []
  for (const m of detail.timeline) {
    const i = Math.floor(m.minute / BUCKET_MINUTES)
    while (buckets.length <= i)
      buckets.push({ sales: 0, viewers: 0, comments: 0 })
    buckets[i].sales += m.gmvCents
    buckets[i].comments += m.comments
    buckets[i].viewers = Math.max(buckets[i].viewers, m.viewers)
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-semibold text-neutral-900">
            During the LIVE
          </h3>
          {(Object.keys(METRICS) as (keyof typeof METRICS)[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={metric === key}
              onClick={() => setMetric(key)}
              className={`rounded-full px-3 py-1 text-xs font-medium ${
                metric === key
                  ? 'bg-neutral-900 text-white'
                  : 'bg-white text-neutral-600'
              }`}
            >
              {METRICS[key]}
            </button>
          ))}
        </div>
        <LineChart
          values={buckets.map((b) => b[metric])}
          labels={buckets.map((_, i) =>
            phTime(
              new Date(
                Date.parse(live.startedAt) + i * BUCKET_MINUTES * 60_000,
              ).toISOString(),
              { hour: 'numeric', minute: '2-digit' },
            ),
          )}
          formatValue={(v) =>
            metric === 'sales' ? formatCentsAsPHP(v) : v.toLocaleString('en-US')
          }
        />
        <div className="mt-1 mb-3 flex justify-between text-xs text-neutral-400">
          <span>
            {phTime(live.startedAt, { hour: 'numeric', minute: '2-digit' })}
          </span>
          {live.endedAt && (
            <span>
              {phTime(live.endedAt, { hour: 'numeric', minute: '2-digit' })}
            </span>
          )}
        </div>
        {stats}
      </div>

      <div>
        <h3 className="mb-3 text-sm font-semibold text-neutral-900">
          Top products
        </h3>
        <table className="w-full text-sm">
          <thead className="text-xs text-neutral-500">
            <tr>
              <th className="pb-2 text-left font-medium">Product</th>
              <th className="pb-2 text-right font-medium">Clicks</th>
              <th className="pb-2 text-right font-medium">Sold</th>
              <th className="pb-2 text-right font-medium">TikTok sales</th>
            </tr>
          </thead>
          <tbody>
            {detail.products.slice(0, 10).map((p) => (
              <tr key={p.id} className="border-t border-neutral-200">
                <td className="py-2 pr-3">{p.name}</td>
                <td className="py-2 text-right">{p.clicks}</td>
                <td className="py-2 text-right">{p.itemsSold}</td>
                <td className="py-2 text-right whitespace-nowrap">
                  {formatCentsAsPHP(p.gmvCents)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-neutral-500">
          Includes orders that were cancelled later.
        </p>
      </div>
    </div>
  )
}
