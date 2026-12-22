import { Link, useRouteContext, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { useCurrency } from '#/lib/currency/CurrencyContext'
import { optimizedImageUrl } from '#/lib/utils/image-optimize'
import { Star } from 'lucide-react'
import { CARD_RATING_MIN_REVIEWS } from '#/lib/reviews/snippets'
import { badgeOutOfStockClassName } from './ui'
import {
  parseListingSizes,
  summarizeCardSizes,
} from '#/lib/storefront/card-sizes'
import type { CardSizeSummary } from '#/lib/storefront/card-sizes'
import { trackStorefrontEvent } from '#/lib/analytics/storefront-event'
import { useQuickAdd } from './QuickAdd'
import type { QuickAddProduct } from './QuickAdd'
import type {
  StorefrontListingProduct,
  WithSalePrice,
} from '#/server/products/queries'

interface ProductCardProps {
  product: StorefrontListingProduct & Partial<WithSalePrice>
}

/** Horizontally-scrolling image carousel for a product card — swipe on
 *  touch (native scroll-snap, so a real swipe is consumed by the browser's
 *  own scroll gesture and never fires a click, while a plain tap still
 *  falls through to the card's outer Link), dot indicators to jump to a
 *  specific image on any input (their onClick calls preventDefault so a dot
 *  click doesn't also navigate).
 *
 *  Only image 0 is mounted (and therefore requested) until the card is
 *  "activated" — hovered on desktop, touched on mobile, or a dot for an
 *  unmounted slide is clicked. Confirmed live: with every slide mounted
 *  unconditionally, `loading="lazy"` alone didn't stop most of them from
 *  loading anyway (750 mounted <img>s across one homepage's worth of
 *  cards, 349 requested within 5s of a fresh load with zero interaction —
 *  87% of those were carousel images 2+, never the one actually visible).
 *  Activating per-card, not globally, keeps every other card's cost at
 *  zero — this only ever affects the one card a shopper actually touches.
 *  Dots always reflect the *real* image count (from `images`, not the
 *  possibly-still-1-image `visibleImages`) so nothing about the visible UI
 *  changes across activation — the optimization is invisible. */
function ProductCardImages({
  images,
  name,
}: {
  images: string[]
  name: string
}) {
  const [activeIndex, setActiveIndex] = useState(0)
  const [activated, setActivated] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Set when a dot for a not-yet-mounted slide is clicked before the card
  // has activated — the jump-to-slide below runs once activation's re-render
  // has actually mounted that slide, rather than scrolling into empty space.
  const pendingScrollIndex = useRef<number | null>(null)

  if (images.length === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center text-sm text-neutral-400 dark:text-neutral-600">
        No image
      </div>
    )
  }

  const visibleImages = activated ? images : images.slice(0, 1)

  function activate() {
    setActivated(true)
  }

  function scrollToIndex(index: number) {
    if (!activated) {
      pendingScrollIndex.current = index
      setActivated(true)
      return
    }
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ left: index * el.clientWidth, behavior: 'smooth' })
    setActiveIndex(index)
  }

  // Runs right after an activation triggered by a dot click actually mounts
  // the rest of the slides — jumps straight to the requested one instead of
  // leaving the customer looking at slide 0 after they asked for slide 3.
  useEffect(() => {
    if (!activated || pendingScrollIndex.current === null) return
    const index = pendingScrollIndex.current
    pendingScrollIndex.current = null
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ left: index * el.clientWidth })
    setActiveIndex(index)
  }, [activated])

  function handleScroll() {
    const el = scrollRef.current
    if (!el || el.clientWidth === 0) return
    setActiveIndex(Math.round(el.scrollLeft / el.clientWidth))
  }

  return (
    <>
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onMouseEnter={activate}
        onTouchStart={activate}
        className="flex h-full w-full snap-x snap-mandatory overflow-x-auto transition duration-300 group-hover:scale-105 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {visibleImages.map((url, i) => (
          <img
            key={url}
            src={optimizedImageUrl(url, 640)}
            alt={i === 0 ? name : ''}
            loading="lazy"
            draggable={false}
            className="h-full w-full flex-none snap-start object-contain"
          />
        ))}
      </div>
      {images.length > 1 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center gap-1">
          {images.map((_, i) => (
            <button
              key={i}
              type="button"
              aria-label={`Show image ${i + 1} of ${images.length}`}
              onClick={(e) => {
                e.preventDefault()
                scrollToIndex(i)
              }}
              className={`pointer-events-auto size-1.5 rounded-full transition ${
                i === activeIndex
                  ? 'bg-neutral-900 dark:bg-white'
                  : 'bg-neutral-900/30 dark:bg-white/50'
              }`}
            />
          ))}
        </div>
      )}
    </>
  )
}

export function ProductCard({ product }: ProductCardProps) {
  const { formatPriceWithMarkup: formatPrice } = useCurrency()
  // is_pre_order is an explicit staff choice and wins outright — the badge
  // shows whenever any variant is flagged pre-order, regardless of how much
  // real stock the product otherwise has on hand.
  const isPreOrder = product.has_pre_order_stock
  const outOfStock = !isPreOrder && product.total_stock <= 0
  const onSale =
    product.salePriceCents != null &&
    product.salePriceCents < product.min_price_cents
  const sizeSummary = outOfStock
    ? null
    : summarizeCardSizes(parseListingSizes(product.sizes))
  const showRating =
    product.ratingCount != null &&
    product.ratingAvg != null &&
    product.ratingCount >= CARD_RATING_MIN_REVIEWS
  const percentOff = onSale
    ? Math.round((1 - product.salePriceCents! / product.min_price_cents) * 100)
    : 0

  return (
    // preload={false} overrides the router's site-wide `intent` default —
    // this is the one link type dense enough (a grid can show 24+ at once)
    // that hover/touch-intent preloading turns into real cost: measured
    // live, hovering 5 product cards with zero clicks fired 10 full
    // backend loads (root + product data, the latter alone ~6 Supabase
    // queries) for products nobody selected. Every other link on the site
    // (nav, footer, a handful of related-product cards) stays low-density
    // enough that intent preloading is still worth it there.
    // `contents` on the wrapper and link: the image, title, price and sizes
    // become the four rows of the grid cell (ProductGrid's <li>
    // is a subgrid), so each row lines up across a whole row of cards no
    // matter how long a title is. Review stars sit on the photo.
    <div className="group contents">
      <Link
        to="/products/$slug"
        params={{ slug: product.slug }}
        preload={false}
        className="contents"
      >
        <div className="relative aspect-square overflow-hidden rounded-xl bg-neutral-100 dark:bg-neutral-900">
          <ProductCardImages images={product.images} name={product.name} />
          {isPreOrder ? (
            <span className="absolute top-3 left-3 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
              Pre-Order
            </span>
          ) : (
            outOfStock && (
              <span
                className={`absolute left-3 top-3 ${badgeOutOfStockClassName}`}
              >
                Out of stock
              </span>
            )
          )}
          {showRating && (
            <span
              className="absolute top-3 right-3 flex items-center gap-1 rounded-full bg-white/90 px-2 py-0.5 text-xs text-neutral-700 shadow-sm"
              aria-label={`Rated ${product.ratingAvg!.toFixed(1)} out of 5 from ${product.ratingCount} reviews`}
            >
              <Star
                aria-hidden="true"
                className="h-3 w-3 fill-yellow-400 text-yellow-400"
              />
              <span className="font-semibold text-neutral-900">
                {product.ratingAvg!.toFixed(1)}
              </span>
              <span>({product.ratingCount})</span>
            </span>
          )}
          {!outOfStock && onSale && (
            <span className="sf-sale-badge absolute left-3 top-3 rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">
              Sale
            </span>
          )}
        </div>
        <p className="mt-3 text-sm font-medium text-neutral-900 dark:text-white">
          {product.name}
        </p>
        {onSale ? (
          <p className="mt-0.5 flex items-center gap-1.5 self-start text-sm">
            <span className="sf-sale-price text-red-600 dark:text-red-400">
              {formatPrice(product.salePriceCents!)}
            </span>
            <span className="text-neutral-400 line-through dark:text-neutral-600">
              {formatPrice(product.min_price_cents)}
            </span>
            <span className="sf-sale-percent text-xs font-semibold text-red-600 dark:text-red-400">
              {percentOff}% off
            </span>
          </p>
        ) : (
          <p className="mt-0.5 self-start text-[color:var(--price-text-light,#737373)] text-sm dark:text-[color:var(--price-text-dark,#a3a3a3)]">
            {formatPrice(product.min_price_cents)}
          </p>
        )}
      </Link>
      {sizeSummary ? (
        <CardSizes
          product={{
            id: product.id,
            slug: product.slug,
            name: product.name,
            image: product.images[0] ?? null,
          }}
          summary={sizeSummary}
        />
      ) : (
        <div aria-hidden="true" />
      )}
    </div>
  )
}

// Pills share the row equally (flex-1) so all six sizes always fit on one
// line, even on narrow phone cards; max-w keeps a 2-size row from
// stretching into wide bars.
const pillClassName =
  'sf-size-pill inline-flex h-5 max-w-11 min-w-0 flex-1 basis-0 items-center justify-center rounded-full border px-0.5 text-[9px] leading-none tracking-tight sm:text-[10px] font-medium whitespace-nowrap'

/** Every size as a pill under the price, on one line. Sold-out sizes are
 *  crossed out and not clickable. Tapping an available size opens the quick
 *  add dialog (QuickAdd.tsx) with that size picked; the pill stays a real
 *  link to the product page for no-JS, modifier-clicks and crawlers. Always server-rendered and shown
 *  by CSS when <html data-ab-cs="B"> (lib/experiments/card-sizes.ts), so
 *  cached HTML is the same for everyone and nothing shifts on load. */
function CardSizes({
  product,
  summary,
}: {
  product: QuickAddProduct
  summary: CardSizeSummary
}) {
  const { slug, id: productId } = product
  const { storefrontScope } = useRouteContext({ from: '__root__' })
  const openQuickAdd = useQuickAdd()
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  function trackChip(size: string) {
    trackStorefrontEvent({
      eventType: 'size_chip_click',
      path: pathname,
      brand: storefrontScope.brand,
      productId,
      metadata: { size },
    })
  }

  return (
    <div className="ab-cs-b mt-2 hidden self-start text-xs text-neutral-600 dark:text-neutral-400">
      <div className="flex flex-nowrap items-center gap-0.5 overflow-hidden">
        {summary.sizes.map((s) =>
          s.available ? (
            <Link
              key={s.size}
              to="/products/$slug"
              params={{ slug }}
              search={{ size: s.size }}
              preload={false}
              onClick={(e) => {
                trackChip(s.size)
                if (
                  !openQuickAdd ||
                  e.metaKey ||
                  e.ctrlKey ||
                  e.shiftKey ||
                  e.altKey ||
                  e.button !== 0
                )
                  return
                e.preventDefault()
                openQuickAdd(product, s.size)
              }}
              className={`${pillClassName} ${
                s.preorder
                  ? 'border-amber-500 text-amber-700 dark:border-amber-400 dark:text-amber-300'
                  : 'border-neutral-300 text-neutral-800 hover:border-neutral-900 dark:border-neutral-600 dark:text-neutral-200 dark:hover:border-white'
              }`}
              title={s.preorder ? 'Pre-order' : undefined}
              aria-label={`Quick add size ${s.size}${s.preorder ? ', pre-order' : ''}`}
              aria-haspopup={openQuickAdd ? 'dialog' : undefined}
            >
              {s.size}
            </Link>
          ) : (
            <span
              key={s.size}
              className={`${pillClassName} border-neutral-200 text-neutral-400 line-through decoration-[#ef4444] decoration-[1.5px] dark:border-neutral-800 dark:text-neutral-600`}
              aria-label={`Size ${s.size}, sold out`}
            >
              {s.size}
            </span>
          ),
        )}
      </div>
      {summary.lowStock && (
        <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-500">
          Only {summary.lowStock.left} left in {summary.lowStock.size}
        </p>
      )}
    </div>
  )
}
