import { useEffect, useRef, useState } from 'react'
import { BadgeCheck } from 'lucide-react'
import { Stars } from '#/components/storefront/Stars'
import { ImageLightbox } from '#/components/storefront/ImageLightbox'
import { trackStorefrontEvent } from '#/lib/analytics/storefront-event'
import { sortReviews, truncateSnippet } from '#/lib/reviews/snippets'
import type {
  PublicReview,
  RatingBreakdown,
  ReviewSort,
} from '#/lib/reviews/snippets'
import type { StoreRating } from '#/server/reviews/queries'
import { cn } from '#/lib/utils/cn'

const REVIEWS_PER_PAGE = 5

/** Event a rating link dispatches so the reviews section opens itself
 *  (if collapsed) and flashes its heading. */
const REVIEWS_OPEN_EVENT = 'spades:open-reviews'

export interface ReviewsTrackingContext {
  productId: string
  path: string
  brand: string
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** The reviews section that's actually on screen — mobile and desktop
 *  each render their own (the other is display:none). */
function visibleReviewsSection(): HTMLElement | null {
  const sections = document.querySelectorAll<HTMLElement>(
    '[data-reviews-section]',
  )
  for (const el of sections) {
    if (el.offsetParent !== null) return el
  }
  return null
}

/** Opens + scrolls to the reviews, keeping #reviews in the URL. */
export function goToReviews(): void {
  window.dispatchEvent(new Event(REVIEWS_OPEN_EVENT))
  // Next frame: the section may have just expanded.
  requestAnimationFrame(() => {
    const target = visibleReviewsSection()
    if (!target) return
    target.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    })
    if (window.location.hash !== '#reviews') {
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${window.location.search}#reviews`,
      )
    }
  })
}

function reviewCountLabel(count: number): string {
  return `${count.toLocaleString('en-PH')} ${count === 1 ? 'review' : 'reviews'}`
}

/** "★★★★★ 4.9 · 128 reviews" — a real link to #reviews. */
export function ReviewsRatingLink({
  averageRating,
  reviewCount,
  source,
  tracking,
  className,
}: {
  averageRating: number
  reviewCount: number
  source: 'title' | 'buy_box'
  tracking: ReviewsTrackingContext
  className?: string
}) {
  if (reviewCount === 0) return null
  return (
    <a
      href="#reviews"
      aria-label={`Rated ${averageRating.toFixed(1)} out of 5 from ${reviewCountLabel(reviewCount)}. Go to reviews`}
      onClick={(e) => {
        e.preventDefault()
        trackStorefrontEvent({
          eventType: 'reviews_link_click',
          path: tracking.path,
          brand: tracking.brand,
          productId: tracking.productId,
          metadata: { source },
        })
        goToReviews()
      }}
      className={cn(
        'group inline-flex cursor-pointer items-center gap-2 text-sm text-neutral-600 dark:text-neutral-400',
        className,
      )}
    >
      <Stars rating={averageRating} size={15} />
      <span className="group-hover:underline group-hover:underline-offset-2">
        <span className="font-semibold text-neutral-900 dark:text-white">
          {averageRating.toFixed(1)}
        </span>{' '}
        · {reviewCountLabel(reviewCount)}
      </span>
    </a>
  )
}

/**
 * Under Add to cart: the rating link and 1–2 short review snippets. With
 * no reviews of its own, the brand's store rating — clearly labeled as the
 * store's, never as this product's.
 */
export function BuyBoxReviews({
  averageRating,
  reviewCount,
  snippets,
  storeRating,
  tracking,
}: {
  averageRating: number
  reviewCount: number
  snippets: PublicReview[]
  storeRating: StoreRating | null
  tracking: ReviewsTrackingContext
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  const showStore = reviewCount === 0 && storeRating !== null

  useEffect(() => {
    const el = rootRef.current
    if (!el || (snippets.length === 0 && !showStore)) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        trackStorefrontEvent({
          eventType: 'reviews_snippet_view',
          path: tracking.path,
          brand: tracking.brand,
          productId: tracking.productId,
          metadata: {
            snippet_count: snippets.length,
            review_ids: snippets.map((s) => s.id),
            store_rating: showStore,
          },
          onceKey: tracking.productId,
        })
        observer.disconnect()
      },
      { threshold: 0.5 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [tracking.productId])

  function trackClick(reviewId: string | null, target: string) {
    trackStorefrontEvent({
      eventType: 'reviews_snippet_click',
      path: tracking.path,
      brand: tracking.brand,
      productId: tracking.productId,
      metadata: { review_id: reviewId, target },
    })
  }

  if (reviewCount === 0 && !showStore) return null

  return (
    <div ref={rootRef} className="mt-4">
      {showStore ? (
        <a
          href="/reviews"
          onClick={() => trackClick(null, 'store_rating')}
          className="group inline-flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-400"
        >
          <Stars rating={storeRating.average} size={14} />
          <span className="group-hover:underline group-hover:underline-offset-2">
            <span className="font-semibold text-neutral-900 dark:text-white">
              {storeRating.average.toFixed(1)}
            </span>{' '}
            {storeRating.brandLabel} store rating ·{' '}
            {reviewCountLabel(storeRating.count)}
          </span>
        </a>
      ) : (
        <ReviewsRatingLink
          averageRating={averageRating}
          reviewCount={reviewCount}
          source="buy_box"
          tracking={tracking}
        />
      )}

      {snippets.length > 0 && (
        <ul className="mt-3 space-y-3">
          {snippets.map((review) => (
            <li
              key={review.id}
              className="flex gap-3 rounded-md bg-neutral-50 p-3 dark:bg-neutral-900"
            >
              {review.photoUrls[0] && (
                <button
                  type="button"
                  onClick={() => {
                    setLightboxUrl(review.photoUrls[0])
                    trackClick(review.id, 'photo')
                  }}
                  aria-label="View customer photo full screen"
                  className="shrink-0 cursor-zoom-in"
                >
                  <img
                    src={review.photoUrls[0]}
                    alt=""
                    width={56}
                    height={56}
                    loading="lazy"
                    className="size-14 rounded object-cover"
                  />
                </button>
              )}
              <a
                href="#reviews"
                onClick={(e) => {
                  e.preventDefault()
                  trackClick(review.id, 'text')
                  goToReviews()
                }}
                className="min-w-0 flex-1 text-sm"
              >
                <Stars rating={review.rating} size={12} />
                {review.reviewText && (
                  <p className="mt-1 text-neutral-700 dark:text-neutral-300">
                    “{truncateSnippet(review.reviewText)}”
                  </p>
                )}
                <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-neutral-500 dark:text-neutral-400">
                  {review.displayName && (
                    <span className="font-medium text-neutral-700 dark:text-neutral-300">
                      {review.displayName}
                    </span>
                  )}
                  {review.verified && <VerifiedBadge />}
                  {review.size && <span>Size {review.size}</span>}
                </p>
              </a>
            </li>
          ))}
        </ul>
      )}
      <ImageLightbox
        url={lightboxUrl}
        onClose={() => setLightboxUrl(null)}
        alt="Customer photo, full size"
      />
    </div>
  )
}

function VerifiedBadge() {
  return (
    <span className="inline-flex items-center gap-0.5 text-green-700 dark:text-green-400">
      <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
      Verified buyer
    </span>
  )
}

function BreakdownBars({ breakdown }: { breakdown: RatingBreakdown }) {
  return (
    <ul className="mt-3 space-y-1" aria-label="Rating breakdown">
      {breakdown.counts.map((count, i) => {
        const stars = 5 - i
        const pct = breakdown.total ? (count / breakdown.total) * 100 : 0
        return (
          <li
            key={stars}
            className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400"
          >
            <span className="w-6 shrink-0">{stars}★</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
              <span
                className="block h-full rounded-full bg-yellow-400"
                style={{ width: `${pct}%` }}
              />
            </span>
            <span className="w-8 shrink-0 text-right">{count}</span>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * The reviews section. "scroll" (desktop): reviews inside a capped-height
 * scroll box next to the description column. "paginate" (mobile): pages of
 * 5 with Previous/Next. Both carry data-reviews-section; rating links
 * scroll to whichever one is visible, open it if collapsed and flash the
 * heading.
 */
export function ProductReviewsList({
  reviews,
  breakdown,
  mode = 'paginate',
  maxHeightPx,
  anchorId,
}: {
  reviews: PublicReview[]
  breakdown: RatingBreakdown
  mode?: 'scroll' | 'paginate'
  /** "scroll" mode only — falls back to a fixed 26rem until the caller has
   *  measured a real value (see $slug.tsx's boxHeights). */
  maxHeightPx?: number
  anchorId: string
}) {
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState(true)
  const [sort, setSort] = useState<ReviewSort>('helpful')
  const [onlyPhotos, setOnlyPhotos] = useState(false)
  const [flash, setFlash] = useState(false)
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  const photoCount = reviews.filter((r) => r.photoUrls.length > 0).length

  useEffect(() => {
    let timer: number | undefined
    function onOpen() {
      setOpen(true)
      setFlash(true)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setFlash(false), 1000)
    }
    window.addEventListener(REVIEWS_OPEN_EVENT, onOpen)
    return () => {
      window.removeEventListener(REVIEWS_OPEN_EVENT, onOpen)
      window.clearTimeout(timer)
    }
  }, [])

  const sorted = sortReviews(reviews, sort, onlyPhotos)
  const pageCount = Math.ceil(sorted.length / REVIEWS_PER_PAGE)
  const visibleReviews =
    mode === 'scroll'
      ? sorted
      : sorted.slice((page - 1) * REVIEWS_PER_PAGE, page * REVIEWS_PER_PAGE)

  return (
    <section
      id={anchorId}
      data-reviews-section
      aria-labelledby={`${anchorId}-heading`}
      className="mt-6 scroll-mt-24 border-t border-neutral-200 pt-6 dark:border-neutral-800"
    >
      <h2 id={`${anchorId}-heading`}>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className={cn(
            '-mx-1 flex w-full items-center justify-between rounded px-1 text-sm font-semibold uppercase tracking-wide text-neutral-500 transition-colors duration-300 dark:text-neutral-400',
            flash &&
              'bg-yellow-100 text-neutral-900 dark:bg-yellow-900/40 dark:text-white',
          )}
        >
          <span>Reviews{reviews.length > 0 && ` (${reviews.length})`}</span>
          <span aria-hidden="true">{open ? '−' : '+'}</span>
        </button>
      </h2>
      {open &&
        (reviews.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-500 dark:text-neutral-400">
            No reviews yet for this product.
          </p>
        ) : (
          <>
            <div className="flex items-baseline gap-2 pt-3">
              <span className="text-2xl font-bold">
                {breakdown.average.toFixed(1)}
              </span>
              <Stars rating={breakdown.average} size={14} />
            </div>
            <BreakdownBars breakdown={breakdown} />

            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
              {photoCount > 0 && (
                <button
                  type="button"
                  aria-pressed={onlyPhotos}
                  onClick={() => {
                    setOnlyPhotos((v) => !v)
                    setPage(1)
                  }}
                  className={cn(
                    'rounded-full border px-3 py-1',
                    onlyPhotos
                      ? 'border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-950'
                      : 'border-neutral-300 dark:border-neutral-700',
                  )}
                >
                  Reviews with photos ({photoCount})
                </button>
              )}
              <label className="ml-auto flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
                Sort
                <select
                  value={sort}
                  onChange={(e) => {
                    setSort(e.target.value as ReviewSort)
                    setPage(1)
                  }}
                  className="rounded border border-neutral-300 bg-transparent px-1.5 py-1 text-neutral-900 dark:border-neutral-700 dark:text-white"
                >
                  <option value="helpful">Most helpful</option>
                  <option value="newest">Newest</option>
                  <option value="photos">With photos</option>
                </select>
              </label>
            </div>

            <ul
              className={
                mode === 'scroll'
                  ? 'mt-4 flex flex-col gap-5 overflow-y-auto pr-3'
                  : 'mt-4 flex flex-col gap-5'
              }
              style={
                mode === 'scroll'
                  ? { height: maxHeightPx ?? '26rem' }
                  : undefined
              }
            >
              {visibleReviews.map((review) => (
                <li
                  key={review.id}
                  className="border-b border-neutral-100 pb-5 last:border-b-0 dark:border-neutral-800"
                >
                  <div className="flex items-center justify-between">
                    <Stars rating={review.rating} size={14} />
                    <span className="text-xs text-neutral-400 dark:text-neutral-500">
                      {new Date(review.createdAt).toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })}
                    </span>
                  </div>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm font-medium text-neutral-900 dark:text-white">
                    {review.displayName ?? 'Customer'}
                    {review.verified && (
                      <span className="text-xs font-normal">
                        <VerifiedBadge />
                      </span>
                    )}
                    {review.size && (
                      <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
                        Size {review.size}
                      </span>
                    )}
                  </p>
                  {review.reviewText && (
                    <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
                      {review.reviewText}
                    </p>
                  )}
                  {review.photoUrls.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {review.photoUrls.map((url) => (
                        <button
                          key={url}
                          type="button"
                          onClick={() => setLightboxUrl(url)}
                          aria-label="View full-size photo"
                          className="cursor-zoom-in"
                        >
                          <img
                            src={url}
                            alt=""
                            loading="lazy"
                            className="size-16 rounded-md border border-neutral-200 object-cover dark:border-neutral-700"
                          />
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {mode === 'paginate' && pageCount > 1 && (
              <div className="mt-6 flex items-center justify-between text-sm">
                <button
                  type="button"
                  disabled={page === 1}
                  onClick={() => setPage((p) => p - 1)}
                  className="rounded-full border border-neutral-300 px-4 py-1.5 disabled:opacity-40 dark:border-neutral-700"
                >
                  Previous
                </button>
                <span className="text-neutral-500 dark:text-neutral-400">
                  Page {page} of {pageCount}
                </span>
                <button
                  type="button"
                  disabled={page === pageCount}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded-full border border-neutral-300 px-4 py-1.5 disabled:opacity-40 dark:border-neutral-700"
                >
                  Next
                </button>
              </div>
            )}
          </>
        ))}
      <ImageLightbox
        url={lightboxUrl}
        onClose={() => setLightboxUrl(null)}
        alt="Review photo, full size"
      />
    </section>
  )
}

/** Landing on a product URL with #reviews goes straight to them. */
export function useScrollToReviewsOnLoad(): void {
  useEffect(() => {
    if (window.location.hash !== '#reviews') return
    const timer = window.setTimeout(goToReviews, 50)
    return () => window.clearTimeout(timer)
  }, [])
}
