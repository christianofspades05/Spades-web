/**
 * Browser-side queue for storefront_visits events. Every event used to be
 * its own recordVisit server call (one Vercel Function invocation each —
 * ~92K/day, about a third of all invocations); a product page alone fires
 * page_view, product_view, shipping_estimate_view, reviews_snippet_view
 * and ugc_view within a second or two. Queuing them and sending every few
 * seconds collapses that into one request per burst.
 *
 * Sent to api/track/events.ts. Flushes:
 * - FIRST_FLUSH_DELAY_MS after a page load's first event, so a visitor who
 *   leaves quickly is counted as reliably as before,
 * - then every LATER_FLUSH_DELAY_MS, so someone tapping through products
 *   sends one request for several pages instead of one per page,
 * - immediately once MAX_BATCH_SIZE events are waiting,
 * - with navigator.sendBeacon when the tab is hidden or the page is being
 *   left (pagehide), so a visitor who closes the tab still gets counted.
 *
 * Fire-and-forget like before: never throws, never blocks the page.
 * Checkout funnel events keep their own immediate sender
 * (checkout-tracking.ts) because some fire right before a payment redirect.
 */
import type { RecordVisitInput } from '#/lib/validation/analytics'

const ENDPOINT = '/api/track/events'
const FIRST_FLUSH_DELAY_MS = 4000
/** Must stay well under MAX_EVENT_AGE_MS (60s) in server/analytics/track.ts,
 *  or events would be recorded later than they happened. */
const LATER_FLUSH_DELAY_MS = 20_000
/** Matches MAX_EVENTS_PER_REQUEST in api/track/events.ts. */
export const MAX_BATCH_SIZE = 25

type QueuedEvent = Omit<Partial<RecordVisitInput>, 'visitorId' | 'path'> & {
  visitorId: string
  path: string
}

let queue: { event: QueuedEvent; queuedAt: number }[] = []
let timer: ReturnType<typeof setTimeout> | null = null
let listening = false
let sentOnce = false

function send(useBeacon: boolean): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  if (queue.length > 0) sentOnce = true
  while (queue.length > 0) {
    const batch = queue.slice(0, MAX_BATCH_SIZE)
    queue = queue.slice(MAX_BATCH_SIZE)
    const now = Date.now()
    const body = JSON.stringify({
      events: batch.map(({ event, queuedAt }) => ({
        ...event,
        ageMs: now - queuedAt,
      })),
    })
    try {
      const sent =
        useBeacon &&
        typeof navigator !== 'undefined' &&
        typeof navigator.sendBeacon === 'function' &&
        navigator.sendBeacon(
          ENDPOINT,
          new Blob([body], { type: 'application/json' }),
        )
      if (!sent) {
        void fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true,
        }).catch(() => {})
      }
    } catch {
      // Tracking must never break the page.
    }
  }
}

function listenForPageExit(): void {
  if (listening) return
  listening = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') send(true)
  })
  window.addEventListener('pagehide', () => send(true))
}

/** Queues one storefront event for the next batched send. */
export function queueStorefrontVisit(event: QueuedEvent): void {
  try {
    if (typeof window === 'undefined') return
    listenForPageExit()
    queue.push({ event, queuedAt: Date.now() })
    if (queue.length >= MAX_BATCH_SIZE) {
      send(false)
    } else if (!timer) {
      timer = setTimeout(
        () => send(false),
        sentOnce ? LATER_FLUSH_DELAY_MS : FIRST_FLUSH_DELAY_MS,
      )
    }
  } catch {
    // Tracking must never break the page.
  }
}

/** Test helper: drops anything queued and cancels the pending send. */
export function resetStorefrontVisitQueueForTests(): void {
  queue = []
  sentOnce = false
  if (timer) clearTimeout(timer)
  timer = null
}
