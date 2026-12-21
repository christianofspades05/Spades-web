/**
 * Fire-and-forget storefront_visits event for product page / cart UI
 * (shipping estimate, reviews). Queued and sent in batches (see
 * event-queue.ts); never throws, never awaited.
 */
import { queueStorefrontVisit } from '#/lib/analytics/event-queue'
import { getOrCreateVisitorId } from '#/lib/analytics/visitor-id'
import type { EventType } from '#/lib/validation/analytics'

const SESSION_KEY = 'spades_storefront_events_tracked'

export function trackStorefrontEvent({
  eventType,
  path,
  brand,
  productId,
  metadata,
  onceKey,
}: {
  eventType: EventType
  path: string
  brand: string
  productId?: string
  metadata?: Record<string, unknown>
  /** When set, fires at most once per browser session for this key. */
  onceKey?: string
}): void {
  try {
    if (onceKey) {
      const raw = window.sessionStorage.getItem(SESSION_KEY)
      const seen = new Set<string>(raw ? (JSON.parse(raw) as string[]) : [])
      const key = `${eventType}:${onceKey}`
      if (seen.has(key)) return
      seen.add(key)
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify([...seen]))
    }
    queueStorefrontVisit({
      visitorId: getOrCreateVisitorId(),
      path,
      eventType,
      productId,
      metadata: metadata ?? {},
      brand,
    })
  } catch {
    // Tracking must never break the page.
  }
}
