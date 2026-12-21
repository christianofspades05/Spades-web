import { createServerFn } from '@tanstack/react-start'
import { visitorGeoFromHeaders } from '#/lib/utils/visitor-geo'
import { getRequestHeader } from '@tanstack/react-start/server'
import type { RecordVisitInput } from '#/lib/validation/analytics'
import {
  recordVisitSchema,
  isValidStorefrontPath,
} from '#/lib/validation/analytics'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'

/**
 * The actual storefront_visits insert, shared by every entry point that
 * writes one — the createServerFn below (page views, the product page's
 * checkout_start) and api/track/checkout.ts's plain POST handler (the
 * checkout funnel events, which need a real HTTP endpoint so
 * navigator.sendBeacon/fetch keepalive can reach it — neither can invoke a
 * createServerFn's own RPC call convention). One insert path, one set of
 * rules, regardless of which of those two reaches it.
 *
 * A `path` that doesn't look like a real storefront page (see
 * isValidStorefrontPath's own doc comment) is silently dropped rather than
 * inserted — same response shape either way, so this gives a direct-POST
 * script nothing to distinguish "rejected" from "recorded" and iterate
 * against. Confirmed live: without this, a script hitting this endpoint
 * directly (no real page load at all) can insert arbitrary junk — this is
 * exactly how thousands/day of fabricated Shopify CDN image paths ended up
 * in storefront_visits, corrupting the visitor/geography dashboards.
 */
export async function insertStorefrontVisit(
  data: RecordVisitInput,
  geo: { country: string | null; city: string | null },
  cookieHeader?: string | null,
): Promise<{ ok: true }> {
  return insertStorefrontVisits([{ data }], geo, cookieHeader)
}

/** One queued event plus, for batched sends, how long ago (ms) the
 *  browser recorded it — see insertStorefrontVisits. */
export interface StorefrontVisitToInsert {
  data: RecordVisitInput
  ageMs?: number
}

/** Batched events are at most this old when they arrive; anything claiming
 *  more is clamped, so a wrong client clock can't backdate rows. */
const MAX_EVENT_AGE_MS = 60_000

/**
 * Inserts any number of events from one visitor's browser in a single
 * Supabase insert. Used one-at-a-time by insertStorefrontVisit and in
 * batches by api/track/events.ts (the client queues storefront events and
 * sends them every few seconds instead of one Vercel Function call per
 * event — see lib/analytics/event-queue.ts).
 *
 * created_at is set to "server now minus the event's age" for batched
 * events, so rows keep their real order and timing instead of all sharing
 * the moment the batch arrived.
 */
export async function insertStorefrontVisits(
  events: StorefrontVisitToInsert[],
  geo: { country: string | null; city: string | null },
  cookieHeader?: string | null,
): Promise<{ ok: true }> {
  const valid = events.filter((e) => isValidStorefrontPath(e.data.path))
  if (valid.length === 0) return { ok: true }

  // Card-sizes A/B group, from the visitor's cookie — never trusted from
  // the request body. Null (not recorded) outside the test window.
  const { resolveRecordedCardSizesVariant } =
    await import('#/server/storefront/experiments')
  const abCardSizes = await resolveRecordedCardSizesVariant(cookieHeader)
  // Seasonal theme the site was showing ('christmas' | 'default'), from
  // the admin schedule and the server clock — never trusted from the
  // request body. Fails open to 'default'. Resolved once per brand.
  const { resolveActiveThemeForBrand } =
    await import('#/server/storefront/seasonal-theme')
  const themeByBrand = new Map<string, Promise<string>>()
  const themeFor = (brand: string): Promise<string> => {
    if (brand !== 'spades' && brand !== 'ysrael' && brand !== 'aspire365') {
      return Promise.resolve('default')
    }
    let theme = themeByBrand.get(brand)
    if (!theme) {
      theme = resolveActiveThemeForBrand(brand)
      themeByBrand.set(brand, theme)
    }
    return theme
  }

  const now = Date.now()
  const rows = await Promise.all(
    valid.map(async ({ data, ageMs }) => {
      const metadata = { ...data.metadata }
      delete metadata.ab_card_sizes
      if (abCardSizes) metadata.ab_card_sizes = abCardSizes
      metadata.theme = await themeFor(data.brand)
      const age =
        typeof ageMs === 'number' && Number.isFinite(ageMs)
          ? Math.min(Math.max(ageMs, 0), MAX_EVENT_AGE_MS)
          : null
      return {
        visitor_id: data.visitorId,
        path: data.path,
        event_type: data.eventType,
        product_id: data.productId,
        metadata,
        ab_card_sizes: abCardSizes,
        brand: data.brand,
        country: geo.country,
        city: geo.city,
        ...(age === null
          ? {}
          : { created_at: new Date(now - age).toISOString() }),
      }
    }),
  )

  const admin = getSupabaseAdminClient()
  const { error } = await admin.from('storefront_visits').insert(rows)
  if (error) throw error
  return { ok: true }
}

/**
 * Public, unauthenticated write — called from every storefront page load so
 * the admin Home dashboard can show real visitor/conversion-rate numbers.
 * No session, no PII: `visitorId` is a random id the browser generates and
 * keeps in localStorage, not tied to any customer account.
 */
export const recordVisit = createServerFn({ method: 'POST' })
  .validator(recordVisitSchema)
  .handler(async ({ data }) => {
    // Best-effort — real headers in production, absent in local dev (see
    // server/currency/geo.ts's identical read of the country header).
    // x-vercel-ip-city is URL-encoded (it's a raw header value, and city
    // names can contain spaces/non-ASCII), so it needs decoding.
    // Cloudflare-proxied domains are handled in visitorGeoFromHeaders.
    const { country, city } = visitorGeoFromHeaders(getRequestHeader)

    return insertStorefrontVisit(
      data,
      { country, city },
      getRequestHeader('cookie'),
    )
  })
