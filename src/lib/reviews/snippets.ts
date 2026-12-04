/**
 * Review snippets under Add to cart, plus the review-list sorting. Pure
 * functions — the product page loader runs them server-side over the
 * product's approved reviews (at most a few dozen per product).
 */

/** What the storefront is allowed to see of a review: no email, no full
 *  name. Built server-side in server/reviews/queries.ts. */
export interface PublicReview {
  id: string
  rating: number
  reviewText: string | null
  photoUrls: string[]
  createdAt: string
  /** "Maria S." — first name + last initial, or null. */
  displayName: string | null
  /** Linked to a real order on this site. */
  verified: boolean
  /** Size bought, when the review is linked to an order. */
  size: string | null
}

/** Cards show a rating only from this many reviews up. */
export const CARD_RATING_MIN_REVIEWS = 3
/** A brand's store-wide rating is only shown once it has this many. */
export const STORE_RATING_MIN_REVIEWS = 20

export const SNIPPET_MAX_CHARS = 120
const MIN_TEXT_CHARS = 30
const FIT_QUALITY_RE =
  /\b(fit|fits|fitting|size|sizing|true to size|tts|quality|fabric|material|cotton|thick|heavy|soft|comfy|comfortable|stitch|stitching|print|tela|kapal|ganda)\b/i

/** "Maria Santos" → "Maria S."; "maria" → "Maria"; blanks → null. */
export function formatReviewerName(name: string | null): string | null {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return null
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  const first = cap(parts[0].slice(0, 30))
  const last = parts.length > 1 ? parts[parts.length - 1] : null
  return last ? `${first} ${last.charAt(0).toUpperCase()}.` : first
}

/** Cuts at a word boundary at or before `max` chars and adds "…". */
export function truncateSnippet(
  text: string,
  max: number = SNIPPET_MAX_CHARS,
): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  const base = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut
  return `${base.replace(/[\s,.;:!-]+$/, '')}…`
}

function textLength(r: PublicReview): number {
  return r.reviewText?.trim().length ?? 0
}

function hasPhoto(r: PublicReview): boolean {
  return r.photoUrls.length > 0
}

/**
 * Up to `limit` snippets: photo reviews first, then the most recent 4★/5★
 * reviews with at least 30 characters of text — within each group,
 * reviews that talk about fit / quality / fabric win, then newest first.
 * Never a review under 4★.
 */
export function pickReviewSnippets(
  reviews: PublicReview[],
  limit = 2,
): PublicReview[] {
  const eligible = reviews.filter(
    (r) =>
      r.rating >= 4 && (hasPhoto(r) ? true : textLength(r) >= MIN_TEXT_CHARS),
  )
  return [...eligible]
    .sort((a, b) => {
      const photo = Number(hasPhoto(b)) - Number(hasPhoto(a))
      if (photo !== 0) return photo
      const mention =
        Number(FIT_QUALITY_RE.test(b.reviewText ?? '')) -
        Number(FIT_QUALITY_RE.test(a.reviewText ?? ''))
      if (mention !== 0) return mention
      return b.createdAt.localeCompare(a.createdAt)
    })
    .slice(0, limit)
}

export type ReviewSort = 'helpful' | 'newest' | 'photos'

/** There are no helpful-votes yet, so "Most helpful" ranks by how useful a
 *  review looks: photos, a verified purchase, real text (fit/quality talk
 *  counts extra), then rating and recency. */
function helpfulScore(r: PublicReview): number {
  const len = Math.min(textLength(r), 300)
  return (
    (hasPhoto(r) ? 40 : 0) +
    (r.verified ? 15 : 0) +
    len / 10 +
    (FIT_QUALITY_RE.test(r.reviewText ?? '') ? 10 : 0) +
    r.rating * 2
  )
}

export function sortReviews(
  reviews: PublicReview[],
  sort: ReviewSort,
  onlyWithPhotos = false,
): PublicReview[] {
  const list = onlyWithPhotos ? reviews.filter(hasPhoto) : [...reviews]
  const newest = (a: PublicReview, b: PublicReview) =>
    b.createdAt.localeCompare(a.createdAt)
  if (sort === 'newest') return list.sort(newest)
  if (sort === 'photos') {
    return list.sort(
      (a, b) => Number(hasPhoto(b)) - Number(hasPhoto(a)) || newest(a, b),
    )
  }
  return list.sort((a, b) => helpfulScore(b) - helpfulScore(a) || newest(a, b))
}

export interface RatingBreakdown {
  /** Index 0 = 5★ … index 4 = 1★. */
  counts: [number, number, number, number, number]
  total: number
  average: number
}

export function ratingBreakdown(reviews: PublicReview[]): RatingBreakdown {
  const counts: [number, number, number, number, number] = [0, 0, 0, 0, 0]
  let sum = 0
  for (const r of reviews) {
    const star = Math.min(5, Math.max(1, Math.round(r.rating)))
    counts[5 - star] += 1
    sum += star
  }
  return {
    counts,
    total: reviews.length,
    average: reviews.length ? sum / reviews.length : 0,
  }
}
