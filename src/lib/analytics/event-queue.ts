/**
 * Browser-side queue for storefront_visits events. Every event used to be
 * its own recordVisit server call (one Vercel Function invocation each —
 * ~92K/day, about a third of all invocations); a product page alone fires
 * page_view, product_view, shipping_estimate_view, reviews_snippet_view
 * and ugc_view within a second or two. Queuing them and sending every few
 * seconds collapses that into one request per burst.
 *
 * Sent to api/track/events.ts. Flushes:
 * - FLUSH_DELAY_MS after the first queued event,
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
const FLUSH_DELAY_MS = 4000
/** Matches MAX_EVENTS_PER_REQUEST in api/track/events.ts. */
export const MAX_BATCH_SIZE = 25

type QueuedEvent = Omit<Partial<RecordVisitInput>, 'visitorId' | 'path'> & {
  visitorId: string
  path: string
}

let queue: { event: QueuedEvent; queuedAt: number }[] = []
let timer: ReturnType<typeof setTimeout> | null = null
let listening = false

function send(useBeacon: boolean): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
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
      timer = setTimeout(() => send(false), FLUSH_DELAY_MS)
    }
  } catch {
    // Tracking must never break the page.
  }
}

/** Test helper: drops anything queued and cancels the pending send. */
export function resetStorefrontVisitQueueForTests(): void {
  queue = []
  if (timer) clearTimeout(timer)
  timer = null
}
