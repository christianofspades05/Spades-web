import { useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import {
  getEmailContactsCount,
  listEmailAutomations,
  listEmailContacts,
} from '#/server/admin/email-automations'
import { formatCentsAsPHP } from '#/lib/utils/money'
import {
  DATE_RANGE_PRESETS,
  formatDateRangeLabel,
  resolveDateRange,
} from '#/lib/utils/date-range'
import type { DateRangePreset } from '#/lib/utils/date-range'
import { PageHeader } from '#/components/admin/PageHeader'
import { Card } from '#/components/admin/Card'
import { Badge } from '#/components/admin/Badge'
import { DateRangePicker } from '#/components/admin/DateRangePicker'
import { DonutChart } from '#/components/admin/DonutChart'
import { LineChart } from '#/components/admin/LineChart'
import {
  buttonSecondaryClassName,
  tableCellClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'
import type { EmailAutomation } from '#/types/entities'

const CONTACTS_PAGE_SIZE = 100

// Assigned by row order rather than event_type, so the four
// abandoned-cart-delay automations (same event_type, different delays)
// each still get a visually distinct donut slice.
const DONUT_PALETTE = [
  '#2c6ecb',
  '#f59e0b',
  '#16a34a',
  '#dc2626',
  '#a855f7',
  '#0ea5e9',
  '#78716c',
  '#db2777',
]

const EVENT_TYPE_DESCRIPTIONS: Record<EmailAutomation['event_type'], string> = {
  welcome:
    'Sent immediately when a customer creates an account, or submits their email through the homepage popup (needs a discount attached below for the popup to show at all — its code expires in 24 hours instead of never).',
  abandoned_cart: 'Sent once a cart has been inactive for a while.',
  post_purchase_review: 'Sent some time after an order is delivered.',
  birthday: "Sent once a year, on the customer's birthday.",
  second_purchase:
    'Sent once to first-time buyers after their order is delivered: 7 days after ordering for Metro Manila/Luzon, 14 days for Visayas/Mindanao. Skipped if they already ordered again. Code lasts 7 days.',
}

const numberCellClassName = `${tableCellClassName} text-right whitespace-nowrap tabular-nums`

export const Route = createFileRoute('/admin/email/')({
  validateSearch: z.object({
    q: z.string().optional(),
    onlineStoreOnly: z.boolean().catch(false),
    marketingOptInOnly: z.boolean().catch(false),
    page: z.number().int().min(1).catch(1),
    range: z.enum(DATE_RANGE_PRESETS).catch('last_30_days'),
    from: z.string().optional(),
    to: z.string().optional(),
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ deps }) => {
    const contactFilters = {
      q: deps.q,
      onlineStoreOnly: deps.onlineStoreOnly,
      marketingOptInOnly: deps.marketingOptInOnly,
    }
    const resolved = resolveDateRange(deps.range, {
      from: deps.from,
      to: deps.to,
    })
    const [{ automations, overall }, contacts, { total }] = await Promise.all([
      listEmailAutomations({ data: resolved }),
      listEmailContacts({ data: { ...contactFilters, page: deps.page } }),
      getEmailContactsCount({ data: contactFilters }),
    ])
    return { automations, overall, contacts, total }
  },
  component: EmailMarketingPage,
})

function EmailMarketingPage() {
  const { automations, overall, contacts, total } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const [qInput, setQInput] = useState(search.q ?? '')
  const [automationsTab, setAutomationsTab] = useState<
    'automations' | 'reviews' | 'analytics'
  >('automations')

  // Post-purchase review request gets its own tab — it's the only
  // automation with a "did they write a review" number, which doesn't fit
  // the other automations' columns and made the main table cramped.
  const mainAutomations = automations.filter(
    (a) => a.event_type !== 'post_purchase_review',
  )
  const reviewAutomation = automations.find(
    (a) => a.event_type === 'post_purchase_review',
  )

  const donutSlices = automations
    .filter((a) => a.attributedRevenueCentsInRange > 0)
    .map((a, i) => ({
      label: a.name,
      value: a.attributedRevenueCentsInRange,
      color: DONUT_PALETTE[i % DONUT_PALETTE.length],
    }))

  const page = search.page
  const totalPages = Math.max(1, Math.ceil(total / CONTACTS_PAGE_SIZE))
  const rangeStartIndex = total === 0 ? 0 : (page - 1) * CONTACTS_PAGE_SIZE + 1
  const rangeEndIndex = Math.min(page * CONTACTS_PAGE_SIZE, total)

  function handleSearchSubmit(event: React.FormEvent) {
    event.preventDefault()
    navigate({
      search: (prev) => ({ ...prev, q: qInput || undefined, page: 1 }),
    })
  }

  function handleRangeChange(
    preset: DateRangePreset,
    custom?: { from: string; to: string },
  ) {
    navigate({
      search: (prev) => ({
        ...prev,
        range: preset,
        from: custom?.from,
        to: custom?.to,
      }),
    })
  }

  const resolvedRange = resolveDateRange(search.range, {
    from: search.from,
    to: search.to,
  })

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="Email"
        subtitle="Lifecycle automations and marketing contacts"
        action={
          <DateRangePicker
            preset={search.range}
            from={resolvedRange.from}
            to={resolvedRange.to}
            onChange={handleRangeChange}
          />
        }
      />

      <div className="mb-3 flex items-center gap-1 border-b border-neutral-200">
        <button
          type="button"
          onClick={() => setAutomationsTab('automations')}
          className={`border-b-2 px-3 pb-2 text-xs font-semibold tracking-wider uppercase transition ${
            automationsTab === 'automations'
              ? 'border-neutral-900 text-neutral-900'
              : 'border-transparent text-neutral-400 hover:text-neutral-600'
          }`}
        >
          Automations
        </button>
        <button
          type="button"
          onClick={() => setAutomationsTab('reviews')}
          className={`border-b-2 px-3 pb-2 text-xs font-semibold tracking-wider uppercase transition ${
            automationsTab === 'reviews'
              ? 'border-neutral-900 text-neutral-900'
              : 'border-transparent text-neutral-400 hover:text-neutral-600'
          }`}
        >
          Review Requests
        </button>
        <button
          type="button"
          onClick={() => setAutomationsTab('analytics')}
          className={`border-b-2 px-3 pb-2 text-xs font-semibold tracking-wider uppercase transition ${
            automationsTab === 'analytics'
              ? 'border-neutral-900 text-neutral-900'
              : 'border-transparent text-neutral-400 hover:text-neutral-600'
          }`}
        >
          Analytics
        </button>
      </div>

      {automationsTab === 'automations' && (
        <div className={`${tableWrapperClassName} mb-10`}>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th
                    rowSpan={2}
                    className={`${tableHeadClassName} align-bottom`}
                  >
                    Automation
                  </th>
                  <th
                    rowSpan={2}
                    className={`${tableHeadClassName} align-bottom`}
                  >
                    Status
                  </th>
                  <th
                    rowSpan={2}
                    className={`${tableHeadClassName} align-bottom`}
                  >
                    Discount
                  </th>
                  <th
                    rowSpan={2}
                    className={`${tableHeadClassName} align-bottom`}
                  >
                    Schedule
                  </th>
                  <th
                    colSpan={4}
                    className={`${tableHeadClassName} border-l border-neutral-200 text-center whitespace-nowrap normal-case`}
                  >
                    {formatDateRangeLabel(resolvedRange)}
                  </th>
                  <th
                    colSpan={3}
                    className={`${tableHeadClassName} border-l border-neutral-200 text-center`}
                  >
                    All time
                  </th>
                </tr>
                <tr>
                  <th
                    className={`${tableHeadClassName} border-l border-neutral-200 text-right`}
                  >
                    Sends
                  </th>
                  <th className={`${tableHeadClassName} text-right`}>
                    Revenue
                  </th>
                  <th className={`${tableHeadClassName} text-right`}>Orders</th>
                  <th
                    className={`${tableHeadClassName} text-right whitespace-nowrap`}
                  >
                    Conv. rate
                  </th>
                  <th
                    className={`${tableHeadClassName} border-l border-neutral-200 text-right`}
                  >
                    Sends
                  </th>
                  <th className={`${tableHeadClassName} text-right`}>
                    Revenue
                  </th>
                  <th className={`${tableHeadClassName} text-right`}>Orders</th>
                </tr>
              </thead>
              <tbody>
                {mainAutomations.map((automation) => (
                  <tr key={automation.id} className={tableRowClassName}>
                    <td className={`${tableCellClassName} max-w-64`}>
                      <Link
                        to="/admin/email/$automationId"
                        params={{ automationId: automation.id }}
                        className="font-medium text-neutral-900 hover:underline"
                      >
                        {automation.name}
                      </Link>
                      <p
                        className="line-clamp-1 text-xs text-neutral-500"
                        title={EVENT_TYPE_DESCRIPTIONS[automation.event_type]}
                      >
                        {EVENT_TYPE_DESCRIPTIONS[automation.event_type]}
                      </p>
                    </td>
                    <td className={tableCellClassName}>
                      <Badge
                        tone={automation.is_active ? 'success' : 'neutral'}
                      >
                        {automation.is_active ? 'Active' : 'Inactive'}
                      </Badge>
                    </td>
                    <td className={`${tableCellClassName} text-neutral-500`}>
                      {automation.discount_id ? 'Attached' : '—'}
                    </td>
                    <td
                      className={`${tableCellClassName} whitespace-nowrap text-neutral-500`}
                    >
                      {automation.event_type === 'welcome'
                        ? 'Immediately'
                        : automation.event_type === 'birthday'
                          ? 'On birthday'
                          : automation.event_type === 'second_purchase'
                            ? '7–14d after 1st order'
                            : automation.delay_hours % 24 === 0
                              ? `${automation.delay_hours / 24}d after`
                              : `${automation.delay_hours}h after`}
                    </td>
                    <td
                      className={`${numberCellClassName} border-l border-neutral-100`}
                    >
                      {automation.sendsInRange.toLocaleString('en-US')}
                    </td>
                    <td className={`${numberCellClassName} font-medium`}>
                      {automation.attributedOrderCountInRange > 0 ? (
                        formatCentsAsPHP(
                          automation.attributedRevenueCentsInRange,
                        )
                      ) : (
                        <span className="text-neutral-400">—</span>
                      )}
                    </td>
                    <td className={numberCellClassName}>
                      {automation.attributedOrderCountInRange.toLocaleString(
                        'en-US',
                      )}
                    </td>
                    <td className={numberCellClassName}>
                      {automation.sendsInRange > 0 &&
                      automation.attributedOrderCountInRange > 0 ? (
                        `${((automation.attributedOrderCountInRange / automation.sendsInRange) * 100).toFixed(1)}%`
                      ) : (
                        <span className="text-neutral-400">—</span>
                      )}
                    </td>
                    <td
                      className={`${numberCellClassName} border-l border-neutral-100 text-neutral-500`}
                    >
                      {automation.totalSends.toLocaleString('en-US')}
                    </td>
                    <td className={`${numberCellClassName} text-neutral-500`}>
                      {automation.attributedOrderCount > 0 ? (
                        formatCentsAsPHP(automation.attributedRevenueCents)
                      ) : (
                        <span className="text-neutral-400">—</span>
                      )}
                    </td>
                    <td className={`${numberCellClassName} text-neutral-500`}>
                      {automation.attributedOrderCount.toLocaleString('en-US')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {automationsTab === 'reviews' && reviewAutomation && (
        <Card className="mb-10 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-100 pb-4">
            <div>
              <Link
                to="/admin/email/$automationId"
                params={{ automationId: reviewAutomation.id }}
                className="font-medium text-neutral-900 hover:underline"
              >
                {reviewAutomation.name}
              </Link>
              <p className="mt-0.5 text-xs text-neutral-500">
                {EVENT_TYPE_DESCRIPTIONS[reviewAutomation.event_type]}
              </p>
            </div>
            <div className="flex items-center gap-4 text-sm text-neutral-500">
              <Badge tone={reviewAutomation.is_active ? 'success' : 'neutral'}>
                {reviewAutomation.is_active ? 'Active' : 'Inactive'}
              </Badge>
              <span>14d after delivery</span>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <p className="text-xs font-medium text-neutral-500">Sends</p>
              <p className="mt-1 text-xl font-semibold text-neutral-900">
                {reviewAutomation.totalSends}
              </p>
              <p className="text-xs text-neutral-400">
                {reviewAutomation.sendsInRange} in{' '}
                {formatDateRangeLabel(resolvedRange)}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-neutral-500">
                Bought again within 14 days
              </p>
              <p className="mt-1 text-xl font-semibold text-neutral-900">
                {reviewAutomation.attributedOrderCount > 0
                  ? formatCentsAsPHP(reviewAutomation.attributedRevenueCents)
                  : '—'}
              </p>
              <p className="text-xs text-neutral-400">
                {reviewAutomation.attributedOrderCount}{' '}
                {reviewAutomation.attributedOrderCount === 1
                  ? 'order'
                  : 'orders'}{' '}
                all-time
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-neutral-500">
                Reviews written
              </p>
              <p className="mt-1 text-xl font-semibold text-neutral-900">
                {reviewAutomation.reviewsWritten ?? 0}
              </p>
              <p className="text-xs text-neutral-400">
                {reviewAutomation.reviewRequestsSent &&
                reviewAutomation.reviewRequestsSent > 0
                  ? `${(((reviewAutomation.reviewsWritten ?? 0) / reviewAutomation.reviewRequestsSent) * 100).toFixed(1)}% of ${reviewAutomation.reviewRequestsSent} requested`
                  : 'No requests sent yet'}
              </p>
            </div>
          </div>
        </Card>
      )}

      {automationsTab === 'analytics' && (
        <div className="mb-10 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Card className="p-5">
              <p className="text-xs font-medium text-neutral-500">
                Email-attributed revenue
              </p>
              <p className="mt-1 text-2xl font-semibold text-neutral-900">
                {formatCentsAsPHP(overall.inRange.revenueCents)}
              </p>
              <p className="mt-0.5 text-xs text-neutral-400">
                {overall.storeTotalInRange.revenueCents > 0
                  ? `${((overall.inRange.revenueCents / overall.storeTotalInRange.revenueCents) * 100).toFixed(1)}% of store revenue`
                  : 'No store revenue'}{' '}
                in {formatDateRangeLabel(resolvedRange)}
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs font-medium text-neutral-500">
                Email-attributed orders
              </p>
              <p className="mt-1 text-2xl font-semibold text-neutral-900">
                {overall.inRange.orderCount}
              </p>
              <p className="mt-0.5 text-xs text-neutral-400">
                {overall.storeTotalInRange.orderCount > 0
                  ? `${((overall.inRange.orderCount / overall.storeTotalInRange.orderCount) * 100).toFixed(1)}% of ${overall.storeTotalInRange.orderCount} store orders`
                  : 'No store orders'}{' '}
                in {formatDateRangeLabel(resolvedRange)}
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs font-medium text-neutral-500">
                All-time email-attributed revenue
              </p>
              <p className="mt-1 text-2xl font-semibold text-neutral-900">
                {formatCentsAsPHP(overall.allTime.revenueCents)}
              </p>
              <p className="mt-0.5 text-xs text-neutral-400">
                {overall.allTime.orderCount}{' '}
                {overall.allTime.orderCount === 1 ? 'order' : 'orders'},
                lifetime
              </p>
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="p-6">
              <h2 className="text-sm font-semibold text-neutral-900">
                Revenue by automation
              </h2>
              <p className="text-xs text-neutral-500">
                {formatDateRangeLabel(resolvedRange)} — an order can count
                toward more than one automation if it received several emails
                before buying
              </p>
              {donutSlices.length > 0 ? (
                <div className="mt-6 flex flex-wrap items-center gap-8">
                  <DonutChart slices={donutSlices} />
                  <div className="flex flex-col gap-2.5">
                    {donutSlices.map((slice) => (
                      <div
                        key={slice.label}
                        className="flex items-center gap-2"
                      >
                        <span
                          className="size-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: slice.color }}
                        />
                        <span className="text-sm text-neutral-700">
                          {slice.label}
                        </span>
                        <span className="text-sm font-medium text-neutral-900">
                          {formatCentsAsPHP(slice.value)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="mt-6 text-sm text-neutral-500">
                  No attributed revenue in this range yet.
                </p>
              )}
            </Card>

            <Card className="p-6">
              <h2 className="text-sm font-semibold text-neutral-900">
                Email-attributed sales trend
              </h2>
              <p className="text-xs text-neutral-500">
                Revenue from orders placed in{' '}
                {formatDateRangeLabel(resolvedRange)} that came from an email
                sent in the 14 days before
              </p>
              {overall.dailyInRange.length > 0 ? (
                <div className="mt-6">
                  <LineChart
                    values={overall.dailyInRange.map((d) => d.revenueCents)}
                    labels={overall.dailyInRange.map((d) =>
                      new Date(`${d.date}T00:00:00`).toLocaleDateString(
                        'en-PH',
                        { month: 'short', day: 'numeric' },
                      ),
                    )}
                    formatValue={(v) => formatCentsAsPHP(v)}
                  />
                </div>
              ) : (
                <p className="mt-6 text-sm text-neutral-500">
                  No email-attributed sales in this range yet.
                </p>
              )}
            </Card>
          </div>
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs font-semibold tracking-wider text-neutral-400 uppercase">
          Contacts
        </p>
        <span className="text-xs text-neutral-400">
          {total} {total === 1 ? 'contact' : 'contacts'}
        </span>
      </div>

      <Card className="mb-4 flex flex-wrap items-center gap-4 p-4">
        <form onSubmit={handleSearchSubmit} className="w-full max-w-xs">
          <input
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="Search name or email"
            className="w-full rounded-md border border-neutral-200 px-3 py-1.5 text-sm"
          />
        </form>
        <label className="flex items-center gap-1.5 text-sm text-neutral-600">
          <input
            type="checkbox"
            checked={search.onlineStoreOnly}
            onChange={(e) =>
              navigate({
                search: (prev) => ({
                  ...prev,
                  onlineStoreOnly: e.target.checked,
                  page: 1,
                }),
              })
            }
          />
          Online store only
        </label>
        <label className="flex items-center gap-1.5 text-sm text-neutral-600">
          <input
            type="checkbox"
            checked={search.marketingOptInOnly}
            onChange={(e) =>
              navigate({
                search: (prev) => ({
                  ...prev,
                  marketingOptInOnly: e.target.checked,
                  page: 1,
                }),
              })
            }
          />
          Opted in to marketing only
        </label>
      </Card>

      <div className={tableWrapperClassName}>
        {contacts.length === 0 ? (
          <p className="p-6 text-sm text-neutral-500">No contacts match.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={tableHeadClassName}>Name</th>
                  <th className={tableHeadClassName}>Email</th>
                  <th className={tableHeadClassName}>Account</th>
                  <th className={tableHeadClassName}>Marketing</th>
                  <th className={`${tableHeadClassName} text-right`}>Orders</th>
                </tr>
              </thead>
              <tbody>
                {contacts.map((contact) => (
                  <tr key={contact.id} className={tableRowClassName}>
                    <td className={tableCellClassName}>
                      {contact.full_name ?? '—'}
                    </td>
                    <td className={`${tableCellClassName} text-neutral-500`}>
                      {contact.email}
                    </td>
                    <td className={tableCellClassName}>
                      <Badge tone={contact.auth_user_id ? 'info' : 'neutral'}>
                        {contact.auth_user_id ? 'Online store' : 'Guest'}
                      </Badge>
                    </td>
                    <td className={tableCellClassName}>
                      <Badge
                        tone={contact.marketing_opt_in ? 'success' : 'neutral'}
                      >
                        {contact.marketing_opt_in ? 'Opted in' : 'Opted out'}
                      </Badge>
                    </td>
                    <td className={`${tableCellClassName} text-right`}>
                      {contact.successful_orders_count}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {total > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-neutral-500">
          <p>
            Showing {rangeStartIndex}–{rangeEndIndex} of {total}
          </p>
          <div className="flex items-center gap-3">
            <Link
              to="/admin/email"
              from={Route.fullPath}
              search={(prev) => ({ ...prev, page: page - 1 })}
              aria-disabled={page <= 1}
              className={`${buttonSecondaryClassName} ${page <= 1 ? 'pointer-events-none opacity-40' : ''}`}
            >
              Previous
            </Link>
            <span className="text-xs text-neutral-400">
              Page {page} of {totalPages}
            </span>
            <Link
              to="/admin/email"
              from={Route.fullPath}
              search={(prev) => ({ ...prev, page: page + 1 })}
              aria-disabled={page >= totalPages}
              className={`${buttonSecondaryClassName} ${page >= totalPages ? 'pointer-events-none opacity-40' : ''}`}
            >
              Next
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}
