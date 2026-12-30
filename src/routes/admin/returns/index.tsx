import { z } from 'zod'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { getIncomingReturns } from '#/server/admin/analytics'
import { PageHeader } from '#/components/admin/PageHeader'
import { FilterDropdown } from '#/components/admin/FilterDropdown'
import { IncomingReturnsTab } from '#/components/admin/IncomingReturnsTab'
import { ReturnedItemsTab } from '#/components/admin/ReturnedItemsTab'
import { MissingItemsTab } from '#/components/admin/MissingItemsTab'
import { DATE_RANGE_PRESETS } from '#/lib/utils/date-range'
import {
  MISSING_ITEMS_REPORTED_FILTERS,
  RETURN_ISSUE_FILTERS,
} from '#/lib/validation/admin/missing-items'

const CHANNEL_OPTIONS = [
  { value: 'storefront', label: 'Online Store' },
  { value: 'tiktok_shop', label: 'TikTok Shop' },
  { value: 'shopee', label: 'Shopee' },
  { value: 'lazada', label: 'Lazada' },
] as const

const RETURNS_TABS = ['incoming', 'returned', 'missing'] as const

/**
 * Operations > Returns Management: the day-to-day returns work, split out
 * of the Cancelled & Returns analytics page — parcels on their way back
 * (Incoming Returns) and the daily receiving checklist (Returned Items).
 */
export const Route = createFileRoute('/admin/returns/')({
  validateSearch: z.object({
    tab: z.enum(RETURNS_TABS).catch('returned'),
    channel: z
      .enum(['storefront', 'tiktok_shop', 'shopee', 'lazada'])
      .optional()
      .catch(undefined),
    // Missing & Different tab
    range: z.enum(DATE_RANGE_PRESETS).optional().catch(undefined),
    from: z.string().optional(),
    to: z.string().optional(),
    reported: z
      .enum(MISSING_ITEMS_REPORTED_FILTERS)
      .optional()
      .catch(undefined),
    issue: z.enum(RETURN_ISSUE_FILTERS).optional().catch(undefined),
  }),
  loader: async () => ({ incomingReturns: await getIncomingReturns() }),
  component: ReturnsManagementPage,
})

function ReturnsManagementPage() {
  const { incomingReturns } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const incomingCount = search.channel
    ? incomingReturns.filter((r) => r.source === search.channel).length
    : incomingReturns.length

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="Returns Management"
        subtitle="Returns on their way back, and the daily checklist of parcels that came back."
        action={
          <FilterDropdown
            label="Channel"
            value={search.channel}
            options={CHANNEL_OPTIONS}
            onChange={(channel) =>
              navigate({ search: (prev) => ({ ...prev, channel }) })
            }
          />
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-1 border-b border-neutral-200">
        {(
          [
            {
              key: 'incoming',
              label: 'Incoming Returns',
              badge: incomingCount || undefined,
            },
            { key: 'returned', label: 'Returned Items' },
            { key: 'missing', label: 'Missing & Different' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() =>
              navigate({ search: (prev) => ({ ...prev, tab: tab.key }) })
            }
            className={`border-b-2 px-3 pb-2 text-xs font-semibold tracking-wider uppercase transition ${
              search.tab === tab.key
                ? 'border-neutral-900 text-neutral-900'
                : 'border-transparent text-neutral-400 hover:text-neutral-600'
            }`}
          >
            {tab.label}
            {'badge' in tab && tab.badge !== undefined && (
              <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 normal-case">
                {tab.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {search.tab === 'incoming' ? (
        <IncomingReturnsTab rows={incomingReturns} channel={search.channel} />
      ) : search.tab === 'missing' ? (
        <MissingItemsTab
          channel={search.channel === 'lazada' ? undefined : search.channel}
          search={{
            range: search.range ?? 'last_30_days',
            from: search.from,
            to: search.to,
            reported: search.reported ?? 'all',
            issue: search.issue ?? 'all',
          }}
          onSearchChange={(patch) =>
            navigate({ search: (prev) => ({ ...prev, ...patch }) })
          }
        />
      ) : (
        <ReturnedItemsTab
          channel={search.channel}
          onChannelChange={(channel) =>
            navigate({
              search: (prev) => ({
                ...prev,
                // Manual (admin) orders have no channel filter of their own.
                channel: channel === 'admin' ? undefined : channel,
              }),
            })
          }
        />
      )}
    </div>
  )
}
