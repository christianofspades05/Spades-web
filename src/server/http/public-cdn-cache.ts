import {
  getRequestHeader,
  getRequestUrl,
  setResponseHeader,
} from '@tanstack/react-start/server'
import { STOREFRONT_CACHE_HEADERS } from '#/lib/utils/cache-control'

/**
 * Lets Vercel's CDN cache this server function's response with the same
 * policy as the storefront pages themselves (STOREFRONT_CACHE_HEADERS:
 * 60s fresh, then up to 5 min stale while refreshing in the background).
 *
 * Why: a full page load is already CDN-cached, but every client-side
 * navigation after it (home → product → collection...) calls the page's
 * loader server function directly at /_serverFn/<id>?payload=..., and
 * those GETs had no Cache-Control at all — each one ran a Vercel Function
 * (invocation + CPU + origin transfer) even though the answer is the same
 * for every visitor. The CDN keys on host + full URL (the payload holds the
 * arguments), so each distinct product/filter/brand gets its own entry.
 *
 * Only call this from handlers whose result depends solely on their
 * arguments and the Host — never on cookies, the signed-in customer, or
 * the visitor's country. Vercel never caches a response that sets a
 * cookie, so an unexpected Set-Cookie fails safe (just uncached).
 *
 * Only applies to the /_serverFn/ request itself: the same handler also
 * runs in-process during SSR, where the page route decides its own caching
 * (the cart, checkout or account pages must never pick this header up).
 *
 * Also skipped when the request carries a Supabase auth cookie: several of
 * these handlers read through the RLS-respecting server client, and a
 * signed-in staff member may be allowed to see rows (drafts...) a shopper
 * can't. Only anonymous responses are ever stored; signed-in visitors
 * still read the shared cached copy like everyone else.
 */
export function allowPublicCdnCacheForServerFn(): void {
  try {
    if (!getRequestUrl().pathname.startsWith('/_serverFn/')) return
    const cookie = getRequestHeader('cookie') ?? ''
    if (/(?:^|;\s*)sb-[^=]*-auth-token/.test(cookie)) return
    setResponseHeader(
      'Cache-Control',
      STOREFRONT_CACHE_HEADERS['Cache-Control'],
    )
  } catch {
    // No request context (tests, scripts): nothing to cache.
  }
}
