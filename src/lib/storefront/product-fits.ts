/** Shared (client-safe) shapes and helpers for the product page's
 *  "How Others Are Wearing It" gallery — the server read lives in
 *  server/storefront/product-fits.ts. */
import type {
  CommunityFitBodyType,
  CommunityFitFeedback,
} from '#/types/database.types'
import type { Review } from '#/types/entities'

export interface ProductFitProduct {
  id: string
  slug: string
  name: string
  image: string | null
}

export interface ProductFit {
  id: string
  kind: 'fit' | 'review'
  images: string[]
  /** @handle (no @) when given, else null. */
  handle: string | null
  /** First name only — shown when there's no handle. */
  firstName: string | null
  instagramUrl: string | null
  heightCm: number | null
  bodyType: CommunityFitBodyType | null
  sizeWorn: string | null
  fitFeedback: CommunityFitFeedback | null
  verifiedBuyer: boolean
  featured: boolean
  caption: string | null
  createdAt: string
  /** Other tagged products ("Shop the look") — never the current one. */
  otherProducts: ProductFitProduct[]
}

export function firstNameOf(name: string | null): string | null {
  const first = name?.trim().split(/\s+/)[0]
  return first ? first.slice(0, 30) : null
}

/** Featured first, then verified buyers, then newest. */
export function sortProductFits(fits: ProductFit[]): ProductFit[] {
  return [...fits].sort(
    (a, b) =>
      Number(b.featured) - Number(a.featured) ||
      Number(b.verifiedBuyer) - Number(a.verifiedBuyer) ||
      b.createdAt.localeCompare(a.createdAt),
  )
}

/** Review photos become gallery cards; reviews without photos don't. */
/** Only what the gallery needs — never the reviewer's email. */
export type ReviewForFits = Pick<
  Review,
  | 'id'
  | 'photo_urls'
  | 'customer_name'
  | 'order_id'
  | 'review_text'
  | 'created_at'
>

export function reviewPhotoFits(reviews: ReviewForFits[]): ProductFit[] {
  return reviews
    .filter((r) => r.photo_urls.length > 0)
    .map((r) => ({
      id: `review-${r.id}`,
      kind: 'review' as const,
      images: r.photo_urls,
      handle: null,
      firstName: firstNameOf(r.customer_name),
      instagramUrl: null,
      heightCm: null,
      bodyType: null,
      sizeWorn: null,
      fitFeedback: null,
      verifiedBuyer: r.order_id !== null,
      featured: false,
      caption: r.review_text ? r.review_text.slice(0, 150) : null,
      createdAt: r.created_at,
      otherProducts: [],
    }))
}

/** "Most people say: True to size (78%)" — only with 3+ answers. */
export function fitSummary(
  fits: ProductFit[],
): { feedback: CommunityFitFeedback; percent: number; answers: number } | null {
  const answers = fits
    .map((f) => f.fitFeedback)
    .filter((f): f is CommunityFitFeedback => f !== null)
  if (answers.length < 3) return null
  const counts = new Map<CommunityFitFeedback, number>()
  for (const a of answers) counts.set(a, (counts.get(a) ?? 0) + 1)
  const [feedback, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
  return {
    feedback,
    percent: Math.round((count / answers.length) * 100),
    answers: answers.length,
  }
}
