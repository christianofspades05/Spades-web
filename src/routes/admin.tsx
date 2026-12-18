import { useEffect, useRef, useState } from 'react'
import {
  createFileRoute,
  Outlet,
  redirect,
  useRouterState,
} from '@tanstack/react-router'
import { Menu, X } from 'lucide-react'
import { getStaffSession } from '#/server/admin/auth'
import { AdminNav } from '#/components/admin/AdminNav'
import {
  getUnreadCustomerReplyCount,
  getUnreadFailedDeliveryReplyCount,
} from '#/server/admin/order-emails'
import { getNewRestockDecisionCount } from '#/server/admin/analytics'
import { useVisibleInterval } from '#/lib/hooks/useVisibleInterval'
import {
  notifySafely,
  requestNotificationPermissionIfNeeded,
} from '#/lib/notifications'

// Polled (rather than pushed) since this app has no realtime/websocket
// infra elsewhere — cheap enough (a single COUNT query) to run this often
// without needing one. The dropdown's actual reply list is fetched
// separately by AdminNav itself, only when it's opened.
const UNREAD_REPLIES_POLL_MS = 30_000

// Longer than the replies poll above — this one recomputes the Restock
// Decisions signal set (cached 2 min server-side, see analytics.ts's
// ANALYTICS_CACHE_TTL_MS), not a single COUNT query, so there's no benefit
// to polling faster than that cache actually refreshes.
const NEW_RESTOCK_DECISIONS_POLL_MS = 60_000

export const Route = createFileRoute('/admin')({
  beforeLoad: async () => {
    const staff = await getStaffSession()
    if (!staff) throw redirect({ to: '/admin/login' })
    return { staff }
  },
  component: AdminLayout,
})

const NAV_COLLAPSED_STORAGE_KEY = 'admin-nav-collapsed'

function AdminLayout() {
  const { staff } = Route.useRouteContext()
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [unreadCount, setUnreadCount] = useState(0)
  const [failedDeliveryUnreadCount, setFailedDeliveryUnreadCount] = useState(0)
  const [newRestockDecisionsCount, setNewRestockDecisionsCount] = useState(0)
  // null until the first poll resolves — distinguishes "just loaded, don't
  // notify for whatever was already unread" from a real subsequent increase.
  const previousFailedDeliveryUnreadCountRef = useRef<number | null>(null)
  const previousNewRestockDecisionsCountRef = useRef<number | null>(null)
  // Defaults to expanded during SSR/first paint (localStorage isn't
  // available server-side) and syncs to the stored preference right after
  // mount — a one-frame flash beats a hydration mismatch.
  const [navCollapsed, setNavCollapsed] = useState(false)
  useEffect(() => {
    if (localStorage.getItem(NAV_COLLAPSED_STORAGE_KEY) === '1') {
      setNavCollapsed(true)
    }
  }, [])
  useEffect(() => {
    localStorage.setItem(NAV_COLLAPSED_STORAGE_KEY, navCollapsed ? '1' : '0')
  }, [navCollapsed])
  // Refetches on every navigation too, not just the interval — visiting the
  // order an unread reply points to marks it read server-side
  // (listOrderEmailMessages), so the badge should clear right away rather
  // than up to UNREAD_REPLIES_POLL_MS late.
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  async function pollUnreadCount() {
    try {
      setUnreadCount(await getUnreadCustomerReplyCount())
    } catch {
      // Transient failure — next poll retries; the bell just won't
      // update this cycle.
    }
  }

  // Separate from the bell's general pollUnreadCount above — this one is
  // scoped to only replies on orders cancelled with reason
  // 'failed_delivery' (see getUnreadFailedDeliveryReplyCount), and drives
  // both the Customer Replies nav badge and the desktop notification below.
  async function pollFailedDeliveryUnreadCount() {
    try {
      const count = await getUnreadFailedDeliveryReplyCount()
      const previous = previousFailedDeliveryUnreadCountRef.current
      if (previous !== null && count > previous) {
        const newReplies = count - previous
        notifySafely(
          'New failed-delivery reply',
          newReplies === 1
            ? 'A customer replied to a failed-delivery email.'
            : `${newReplies} customers replied to failed-delivery emails.`,
        )
      }
      previousFailedDeliveryUnreadCountRef.current = count
      setFailedDeliveryUnreadCount(count)
    } catch {
      // Transient failure — next poll retries; the badge just won't
      // update this cycle.
    }
  }

  // Drives the Product Analytics nav badge for "a product newly entered
  // Restock Decisions" (see getNewRestockDecisionCount) — same shape as
  // pollFailedDeliveryUnreadCount above, including the desktop
  // notification on a real increase.
  async function pollNewRestockDecisionsCount() {
    try {
      const count = await getNewRestockDecisionCount()
      const previous = previousNewRestockDecisionsCountRef.current
      if (previous !== null && count > previous) {
        const newCount = count - previous
        notifySafely(
          'New restock decision',
          newCount === 1
            ? 'A product newly needs restocking.'
            : `${newCount} products newly need restocking.`,
        )
      }
      previousNewRestockDecisionsCountRef.current = count
      setNewRestockDecisionsCount(count)
    } catch {
      // Transient failure — next poll retries; the badge just won't
      // update this cycle.
    }
  }

  // Asks once per browser (never re-prompts after a grant/deny) so a new
  // reply can surface as a real desktop notification, not just the nav
  // badge — the badge alone is easy to miss if staff aren't already
  // looking at the sidebar.
  useEffect(() => {
    requestNotificationPermissionIfNeeded()
  }, [])

  useEffect(() => {
    void pollUnreadCount()
    void pollFailedDeliveryUnreadCount()
    void pollNewRestockDecisionsCount()
  }, [pathname])
  useVisibleInterval(pollUnreadCount, UNREAD_REPLIES_POLL_MS)
  useVisibleInterval(pollFailedDeliveryUnreadCount, UNREAD_REPLIES_POLL_MS)
  useVisibleInterval(
    pollNewRestockDecisionsCount,
    NEW_RESTOCK_DECISIONS_POLL_MS,
  )

  return (
    // Admin is light-only: set its own text color so the storefront's dark
    // mode (.dark on <html>, which sets body text to near-white) can't leak
    // into labels and other text without an explicit color class.
    <div className="flex min-h-screen text-neutral-900">
      <AdminNav
        staffRole={staff.role}
        unreadCount={unreadCount}
        failedDeliveryUnreadCount={failedDeliveryUnreadCount}
        newRestockDecisionsCount={newRestockDecisionsCount}
        collapsed={navCollapsed}
        onToggleCollapse={() => setNavCollapsed((v) => !v)}
        className={`hidden shrink-0 border-r lg:flex ${
          navCollapsed ? 'w-16' : 'w-60'
        }`}
      />

      <div
        className={`fixed inset-0 z-40 lg:hidden ${mobileNavOpen ? '' : 'pointer-events-none'}`}
      >
        <div
          onClick={() => setMobileNavOpen(false)}
          className={`absolute inset-0 bg-black/40 transition-opacity ${
            mobileNavOpen ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <AdminNav
          staffRole={staff.role}
          unreadCount={unreadCount}
          failedDeliveryUnreadCount={failedDeliveryUnreadCount}
          newRestockDecisionsCount={newRestockDecisionsCount}
          onNavigate={() => setMobileNavOpen(false)}
          className={`absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r shadow-xl transition-transform duration-200 ${
            mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        />
      </div>

      <div className="flex min-h-screen min-w-0 flex-1 flex-col bg-neutral-50">
        <div className="sticky top-0 z-30 flex items-center gap-3 border-b border-neutral-200 bg-white px-4 py-3 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileNavOpen((v) => !v)}
            aria-label={mobileNavOpen ? 'Close menu' : 'Open menu'}
            className="flex size-9 shrink-0 items-center justify-center rounded-md text-neutral-600 hover:bg-neutral-100"
          >
            {mobileNavOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
          <img src="/logo-black.png" alt="Spades" className="h-4 w-auto" />
        </div>

        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
