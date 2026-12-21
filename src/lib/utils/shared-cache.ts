/**
 * Wraps Vercel Runtime Cache (getCache() from @vercel/functions) with the
 * same get(key, compute) shape as createPromiseCache (see cache.ts) — a
 * cross-instance replacement for the specific caches in
 * src/server/collections/scoped-products.ts that a Sep 2026 traffic audit
 * confirmed as the dominant source of repeated Supabase reads: every warm
 * Fluid/Lambda instance kept its own process-local cache, so the same
 * collection-membership data was independently refetched by every
 * concurrently-active instance. Runtime Cache is shared by every instance
 * in a region (this project deploys to bom1 only), collapsing that
 * duplication down to roughly one real fetch per TTL window, site-wide,
 * instead of one per instance.
 *
 * Fails open, deliberately and always: a Runtime Cache outage, timeout, or
 * malformed stored value must never break the storefront. Every operation
 * (the getCache() factory call itself included — it can throw when no
 * cache context is available) is wrapped so a failure falls straight
 * through to `compute()`, exactly as if nothing were cached at all. A
 * failed write is swallowed outright — the caller already has its correct,
 * already-computed result in hand, so a cache-write failure must never
 * turn into a request failure.
 *
 * Phase 1 only: no active invalidation is wired up here — see
 * scoped-products.ts's own comments for what still bounds staleness.
 *
 * Single-flight dedup (added after the Phase 1 write-volume audit): a
 * process-local `Map<string, Promise<T>>` collapses concurrent callers on
 * the same warm instance requesting the same key into one shared
 * in-flight operation — mirroring what the old process-local
 * createPromiseCache got for free by caching the in-flight promise itself.
 * Runtime Cache has no equivalent of that: without this map, N concurrent
 * callers racing the same miss window each independently do their own
 * get/compute/set, multiplying writes by the fan-out factor (the
 * homepage's 13-way concurrent section load being the clearest case). The
 * map holds only *pending* operations — entries are removed in `finally`
 * the instant the leader settles (success or failure), so it never
 * retains completed results, never grows unbounded, and never becomes a
 * second TTL cache; a request that arrives after the leader has already
 * settled starts a fresh operation and goes through Runtime Cache again
 * like normal.
 *
 * `tags` may be a plain array (when the caller already knows the right tags
 * before computing, e.g. resolveCollectionScopedProductIds, which is keyed
 * by the same collection ids it tags with) or a function of the resolved
 * value (for a cache keyed by something that doesn't itself determine the
 * tag — e.g. collectionListingScopeCache, keyed by collectionSlug, doesn't
 * know the collection's id to tag with until after compute() resolves it).
 *
 * `invalidate` exposes Runtime Cache's own expireTag — same fail-open
 * philosophy as `get`: an invalidation failure must never throw and break
 * the admin write that triggered it, since the write itself already
 * succeeded and the cache entry will still expire on its own via TTL.
 */
import { getCache } from '@vercel/functions'

export interface SharedCacheOptions {
  /**
   * Optional in-memory layer in front of Runtime Cache (off when 0/unset).
   * Every Runtime Cache get() is a billed read, and the hot keys (banner,
   * maintenance flag, market config, automatic discounts...) are read on
   * nearly every storefront request — the Dec 2026 billing audit measured
   * ~1.24M reads/day ($0.55/day), more than the cache was saving. With
   * Fluid Compute one warm instance serves many requests at once, so
   * keeping the value in this instance's memory for a few seconds turns
   * almost all of those reads into free lookups.
   *
   * Trade-off: invalidate() can only clear this layer on the instance that
   * ran it, so other warm instances may keep serving the old value for up
   * to localTtlSeconds longer after an admin edit. Keep it short (a few
   * seconds) for anything that feeds prices, discounts or stock.
   */
  localTtlSeconds?: number
}

/** Memory-layer TTL for display-only settings (banner, maintenance flag,
 *  theme, popup flag...): an admin toggle can take up to a minute longer to
 *  reach every visitor, which is fine for these. */
export const DISPLAY_CONFIG_LOCAL_TTL_SECONDS = 60

/** Memory-layer TTL for anything that feeds prices, discounts, stock or
 *  collection membership: short, so an admin change is never more than a
 *  few seconds later than it already was. */
export const PRICING_DATA_LOCAL_TTL_SECONDS = 5

// Every cache's memory layer, so tests can start each case cold.
const allLocalLayers = new Set<Map<string, unknown>>()

/** Test helper: empties every shared cache's in-memory layer. */
export function clearSharedCacheMemory(): void {
  for (const layer of allLocalLayers) layer.clear()
}

export function createSharedCache<T>(
  ttlSeconds: number,
  cacheOptions: SharedCacheOptions = {},
) {
  const inFlight = new Map<string, Promise<T>>()
  const localTtlMs =
    Math.min(cacheOptions.localTtlSeconds ?? 0, ttlSeconds) * 1000
  const local = new Map<string, { expiresAt: number; value: T }>()
  allLocalLayers.add(local)

  function remember(key: string, value: T): void {
    if (localTtlMs <= 0) return
    // Bounded: drop expired entries first, then the oldest if still big
    // (listing keys vary by filter/page, so this map must not grow forever).
    if (local.size >= 500) {
      const now = Date.now()
      for (const [k, entry] of local) {
        if (entry.expiresAt <= now) local.delete(k)
      }
      if (local.size >= 500) {
        const oldest = local.keys().next()
        if (!oldest.done) local.delete(oldest.value)
      }
    }
    local.set(key, { expiresAt: Date.now() + localTtlMs, value })
  }

  return {
    get(
      key: string,
      compute: () => Promise<T>,
      options?: {
        tags?: string[] | ((value: T) => string[])
        isValid?: (value: unknown) => value is T
      },
    ): Promise<T> {
      if (localTtlMs > 0) {
        const hit = local.get(key)
        if (hit && hit.expiresAt > Date.now()) return Promise.resolve(hit.value)
      }

      const existing = inFlight.get(key)
      if (existing) return existing

      const operation = (async (): Promise<T> => {
        let cache: ReturnType<typeof getCache> | null = null
        try {
          cache = getCache()
        } catch (err) {
          console.error(
            'Runtime Cache unavailable, falling back to direct compute:',
            err,
          )
        }

        if (cache) {
          try {
            const cached = await cache.get(key)
            if (
              cached !== null &&
              cached !== undefined &&
              (!options?.isValid || options.isValid(cached))
            ) {
              remember(key, cached as T)
              return cached as T
            }
          } catch (err) {
            console.error(`Runtime Cache get() failed for key "${key}":`, err)
          }
        }

        const fresh = await compute()

        if (cache) {
          try {
            const tags =
              typeof options?.tags === 'function'
                ? options.tags(fresh)
                : options?.tags
            await cache.set(key, fresh, { ttl: ttlSeconds, tags })
          } catch (err) {
            console.error(`Runtime Cache set() failed for key "${key}":`, err)
          }
        }

        remember(key, fresh)
        return fresh
      })().finally(() => {
        inFlight.delete(key)
      })

      inFlight.set(key, operation)
      return operation
    },

    async invalidate(tags: string[]): Promise<void> {
      if (tags.length === 0) return
      // This instance's memory layer doesn't track tags; just drop all of
      // it so the admin who made the change sees it straight away.
      local.clear()
      let cache: ReturnType<typeof getCache> | null = null
      try {
        cache = getCache()
      } catch (err) {
        console.error('Runtime Cache unavailable, cannot invalidate tags:', err)
        return
      }
      try {
        await cache.expireTag(tags)
      } catch (err) {
        console.error(
          `Runtime Cache expireTag() failed for tags "${tags.join(', ')}":`,
          err,
        )
      }
    },
  }
}
