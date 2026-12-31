import { Link } from '@tanstack/react-router'

const TABS = [
  { key: 'lives', label: 'LIVEs', to: '/admin/analytics/tiktok-live' },
  {
    key: 'payroll',
    label: 'Payroll',
    to: '/admin/analytics/tiktok-live/payroll',
  },
  {
    key: 'calendar',
    label: 'Pay calendar',
    to: '/admin/analytics/tiktok-live/calendar',
  },
] as const

/** Tabs of the TikTok LIVE page. Pay is for the owner and staff they let see
 *  it, so other staff only have the LIVEs and see no tabs. */
export function LiveTabs({
  active,
  show,
}: {
  active: (typeof TABS)[number]['key']
  show: boolean
}) {
  if (!show) return null
  return (
    <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-neutral-200">
      {TABS.map((tab) => (
        <Link
          key={tab.key}
          to={tab.to}
          aria-current={tab.key === active ? 'page' : undefined}
          className={`border-b-2 px-3 pb-2 text-sm font-medium whitespace-nowrap ${
            tab.key === active
              ? 'border-neutral-900 text-neutral-900'
              : 'border-transparent text-neutral-500 hover:text-neutral-800'
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  )
}
