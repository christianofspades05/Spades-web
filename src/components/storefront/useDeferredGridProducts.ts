import { useEffect, useRef, useState } from 'react'
import { loadProductGridProducts } from '#/server/storefront/sections'
import type { RenderedProductGridSection } from '#/server/storefront/sections'

type GridProducts = RenderedProductGridSection['products']

// Start loading a row this far before it scrolls into view, so it's
// usually filled in before the shopper gets there.
const PRELOAD_MARGIN = '1200px 0px'
// Rows already loaded this visit are shown straight away when the shopper
// comes back to the homepage, then refreshed after this long.
const REUSE_FOR_MS = 5 * 60 * 1000

const loaded = new Map<string, { at: number; products: GridProducts }>()

export function resetDeferredGridCacheForTests() {
  loaded.clear()
}

/**
 * Products for one homepage row. Rows the server rendered (the first few)
 * are returned as they are. A deferred row (section.deferred) starts empty
 * and fetches its products once its placeholder gets near the screen.
 * `status` is 'empty' when the collection turned out to have nothing to
 * show, so the row can hide itself the same way a server-rendered empty
 * row would.
 */
export function useDeferredGridProducts(section: RenderedProductGridSection) {
  const deferred = section.deferred === true
  const cached = deferred ? loaded.get(section.collectionSlug) : undefined
  const [products, setProducts] = useState<GridProducts | null>(
    deferred ? (cached?.products ?? null) : section.products,
  )
  const placeholderRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!deferred) {
      setProducts(section.products)
      return
    }
    const slug = section.collectionSlug
    const hit = loaded.get(slug)
    if (hit && Date.now() - hit.at < REUSE_FOR_MS) {
      setProducts(hit.products)
      return
    }

    let cancelled = false
    let started = false
    const load = () => {
      if (started) return
      started = true
      loadProductGridProducts({ data: { collectionSlug: slug } })
        .then((result) => {
          loaded.set(slug, { at: Date.now(), products: result })
          if (!cancelled) setProducts(result)
        })
        .catch((err: unknown) => {
          console.error('Failed to load homepage row:', err)
          if (!cancelled) setProducts([])
        })
    }

    const el = placeholderRef.current
    if (!el || !('IntersectionObserver' in window)) {
      load()
      return () => {
        cancelled = true
      }
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect()
          load()
        }
      },
      { rootMargin: PRELOAD_MARGIN },
    )
    observer.observe(el)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [deferred, section.collectionSlug, section.products])

  const status: 'loading' | 'ready' | 'empty' =
    products === null ? 'loading' : products.length === 0 ? 'empty' : 'ready'
  return { products: products ?? [], status, placeholderRef }
}
