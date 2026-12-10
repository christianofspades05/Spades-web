import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { Search, X } from 'lucide-react'
import { useDebouncedValue } from '#/lib/hooks/useDebouncedValue'
import { quickSearchProducts } from '#/server/products/queries'
import type {
  StorefrontListingProduct,
  WithSalePrice,
} from '#/server/products/queries'
import { useCurrency } from '#/lib/currency/CurrencyContext'
import type { Brand } from '#/server/storefront/domain'
import { inputClassName } from './ui'
import { activeFlagNames, useFeatureFlags } from '#/lib/feature-flags'
import { trackStorefrontEvent } from '#/lib/analytics/storefront-event'

const RECENT_KEY = 'recent_searches'
/** Shown before typing in the full-screen (bottom tab bar) search. */
const POPULAR_SEARCHES = [
  'Boxy crop tee',
  'Polo',
  'Jorts',
  'Hoodie',
  'Mesh shorts',
  'Jersey',
]

function readRecent(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY)
    const list = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(list)
      ? list.filter((x): x is string => typeof x === 'string').slice(0, 6)
      : []
  } catch {
    return []
  }
}

function saveRecent(query: string) {
  try {
    const next = [query, ...readRecent().filter((q) => q !== query)].slice(0, 6)
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // ignore
  }
}

/**
 * In-place search — clicking the header's search icon opens this over the
 * current page (see Header.tsx) instead of navigating to /products, so a
 * shopper can search without losing whatever page they were on.
 */
export function SearchOverlay({
  open,
  onClose,
  brand,
  fullscreen = false,
  source = 'header',
}: {
  open: boolean
  onClose: () => void
  brand: Brand
  /** Full-screen sheet with recent/popular searches (bottom tab bar). */
  fullscreen?: boolean
  source?: 'header' | 'bottom_nav'
}) {
  const flags = useFeatureFlags()
  const [recent, setRecent] = useState<string[]>([])
  const { formatPriceWithMarkup: formatPrice } = useCurrency()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const debouncedQuery = useDebouncedValue(query, 300)
  const [results, setResults] = useState<
    (StorefrontListingProduct & WithSalePrice)[]
  >([])
  const [loading, setLoading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // Fresh every time it's opened, rather than showing whatever was left
  // over from the last time it was closed.
  useEffect(() => {
    if (open) {
      setQuery('')
      setResults([])
      if (fullscreen) setRecent(readRecent())
      trackStorefrontEvent({
        eventType: 'search_open',
        path: window.location.pathname,
        brand,
        metadata: { source, flags: activeFlagNames(flags) },
      })
      // Autofocus needs a tick — the input isn't in the DOM yet on the
      // same render that flips `open` to true.
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const trimmed = debouncedQuery.trim()
    if (!trimmed) {
      setResults([])
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    quickSearchProducts({ data: { q: trimmed, brand } })
      .then((products) => {
        if (!cancelled) setResults(products)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [debouncedQuery, open])

  useEffect(() => {
    if (!open) return
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = ''
    }
  }, [open, onClose])

  if (!open) return null

  const trimmedQuery = query.trim()

  function goToAllResults(term: string = trimmedQuery) {
    if (!term) return
    trackStorefrontEvent({
      eventType: 'search_submit',
      path: window.location.pathname,
      brand,
      metadata: { source, length: term.length, flags: activeFlagNames(flags) },
    })
    if (fullscreen) saveRecent(term)
    navigate({
      to: '/products',
      search: { q: term, sort: 'stock_desc', page: 1 },
    })
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50">
      <div
        className={`absolute inset-0 ${fullscreen ? 'bg-white dark:bg-neutral-950' : 'bg-black/50'}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className={
          fullscreen
            ? 'relative h-full w-full overflow-y-auto pt-[env(safe-area-inset-top)]'
            : 'relative mx-auto mt-20 w-full max-w-lg px-4'
        }
      >
        <div
          className={
            fullscreen
              ? 'bg-white dark:bg-neutral-950'
              : 'rounded-xl bg-white shadow-xl dark:bg-neutral-950'
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              goToAllResults()
            }}
            className="flex items-center gap-3 border-b border-neutral-200 p-4 dark:border-neutral-800"
          >
            <Search className="h-4 w-4 shrink-0 text-neutral-400" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search products..."
              className={`${inputClassName} flex-1 border-none p-0 shadow-none focus:ring-0`}
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close search"
              className="shrink-0 text-neutral-400 hover:text-neutral-950 dark:hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </form>

          {fullscreen && !trimmedQuery && (
            <div className="space-y-6 p-4">
              {recent.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                    Recent searches
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {recent.map((term) => (
                      <button
                        key={term}
                        type="button"
                        onClick={() => goToAllResults(term)}
                        className="rounded-full border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700"
                      >
                        {term}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Popular searches
                </p>
                <div className="flex flex-wrap gap-2">
                  {POPULAR_SEARCHES.map((term) => (
                    <button
                      key={term}
                      type="button"
                      onClick={() => goToAllResults(term)}
                      className="rounded-full bg-neutral-100 px-3 py-1.5 text-sm dark:bg-neutral-900"
                    >
                      {term}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {trimmedQuery && (
            <div className={fullscreen ? '' : 'max-h-[60vh] overflow-y-auto'}>
              {loading && results.length === 0 && (
                <p className="p-4 text-sm text-neutral-500 dark:text-neutral-400">
                  Searching…
                </p>
              )}
              {!loading && results.length === 0 && (
                <p className="p-4 text-sm text-neutral-500 dark:text-neutral-400">
                  No products found for "{trimmedQuery}".
                </p>
              )}
              {results.map((product) => {
                const onSale =
                  product.salePriceCents != null &&
                  product.salePriceCents < product.min_price_cents
                return (
                  <Link
                    key={product.id}
                    to="/products/$slug"
                    params={{ slug: product.slug }}
                    onClick={onClose}
                    className="flex items-center gap-3 p-3 hover:bg-neutral-50 dark:hover:bg-neutral-900"
                  >
                    {product.images[0] ? (
                      <img
                        src={product.images[0]}
                        alt=""
                        className="size-12 shrink-0 rounded-md bg-neutral-100 object-contain dark:bg-neutral-900"
                      />
                    ) : (
                      <div className="size-12 shrink-0 rounded-md bg-neutral-100 dark:bg-neutral-900" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-neutral-900 dark:text-white">
                        {product.name}
                      </p>
                      {onSale ? (
                        <p className="flex items-center gap-1.5 text-xs">
                          <span className="sf-sale-price text-red-600 dark:text-red-400">
                            {formatPrice(product.salePriceCents!)}
                          </span>
                          <span className="text-neutral-400 line-through dark:text-neutral-600">
                            {formatPrice(product.min_price_cents)}
                          </span>
                        </p>
                      ) : (
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">
                          {formatPrice(product.min_price_cents)}
                        </p>
                      )}
                    </div>
                  </Link>
                )
              })}
            </div>
          )}

          {trimmedQuery && (
            <Link
              to="/products"
              search={{ q: trimmedQuery, sort: 'stock_desc', page: 1 }}
              onClick={onClose}
              className="block border-t border-neutral-200 p-3 text-center text-sm font-medium text-neutral-600 hover:text-neutral-950 dark:border-neutral-800 dark:text-neutral-400 dark:hover:text-white"
            >
              See all results for "{trimmedQuery}"
            </Link>
          )}
        </div>
      </div>
    </div>
  )
}
