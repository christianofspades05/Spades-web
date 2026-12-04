/**
 * Public storefront reads for approved reviews. Uses the anon-key request
 * client, not the admin client — approved reviews are readable by anyone via
 * the "public read approved reviews" RLS policy (see
 * supabase/migrations/0014_reviews.sql), same convention as products/collections.
 */
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { z } from 'zod'
import { getSupabaseServerClient } from '#/lib/supabase/server'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import type { Review } from '#/types/entities'
import {
  STOREFRONT_BRANDS,
  STOREFRONT_BRAND_LABELS,
} from '#/lib/validation/admin/storefront-sections'
import {
  STORE_RATING_MIN_REVIEWS,
  formatReviewerName,
  pickReviewSnippets,
  ratingBreakdown,
} from '#/lib/reviews/snippets'
import type { PublicReview, RatingBreakdown } from '#/lib/reviews/snippets'
import { formatSizeLabel } from '#/lib/utils/size-order'
import { getReviewStatsSnapshot } from '#/server/reviews/stats'

/** Columns the server reads for a product's reviews — never
 *  customer_email. customer_name stays server-side (only the "Maria S."
 *  form reaches the browser). */
const REVIEW_ROW_COLUMNS =
  'id, product_id, order_id, customer_name, rating, review_text, photo_urls, created_at'

export type ApprovedReviewRow = Pick<
  Review,
  | 'id'
  | 'product_id'
  | 'order_id'
  | 'customer_name'
  | 'rating'
  | 'review_text'
  | 'photo_urls'
  | 'created_at'
>

export interface StoreRating {
  average: number
  count: number
  brandLabel: string
}

export interface ProductReviews {
  /** Newest first. */
  reviews: PublicReview[]
  averageRating: number
  reviewCount: number
  breakdown: RatingBreakdown
  /** Up to 2 for under Add to cart — see pickReviewSnippets. */
  snippets: PublicReview[]
  /** Brand-wide rating, only when this product has no reviews of its own
   *  (and the brand has enough to be meaningful). Always labeled as the
   *  store's rating in the UI, never the product's. */
  storeRating: StoreRating | null
}

/** Approved reviews for one product (anon client: RLS only returns
 *  approved rows anyway). */
export const resolveApprovedReviewRows = createServerOnlyFn(
  async (productId: string): Promise<ApprovedReviewRow[]> => {
    const supabase = getSupabaseServerClient()
    const { data, error } = await supabase
      .from('reviews')
      .select(REVIEW_ROW_COLUMNS)
      .eq('product_id', productId)
      .eq('status', 'approved')
      .order('created_at', { ascending: false })
    if (error) throw error
    return data
  },
)

/** Size bought, per order, for reviews linked to a real order on this
 *  site. Best-effort: a failure just leaves sizes off. */
async function sizesByOrder(
  productId: string,
  orderIds: string[],
): Promise<Map<string, string>> {
  const sizes = new Map<string, string>()
  if (orderIds.length === 0) return sizes
  try {
    const admin = getSupabaseAdminClient()
    const { data: items, error } = await admin
      .from('order_items')
      .select('order_id, variant_id')
      .in('order_id', orderIds.slice(0, 200))
    if (error) throw error
    const variantIds = [
      ...new Set(
        items.map((i) => i.variant_id).filter((v): v is string => !!v),
      ),
    ]
    if (variantIds.length === 0) return sizes
    const { data: variants, error: vErr } = await admin
      .from('product_variants')
      .select('id, product_id, size')
      .in('id', variantIds)
    if (vErr) throw vErr
    const sizeByVariant = new Map(
      variants
        .filter((v) => v.product_id === productId && v.size)
        .map((v) => [v.id, v.size as string]),
    )
    for (const item of items) {
      const size = item.variant_id ? sizeByVariant.get(item.variant_id) : null
      if (size && !sizes.has(item.order_id)) sizes.set(item.order_id, size)
    }
  } catch (err) {
    console.error('Failed to load review sizes:', err)
  }
  return sizes
}

export const buildProductReviews = createServerOnlyFn(
  async (
    productId: string,
    rows: ApprovedReviewRow[],
    brand: (typeof STOREFRONT_BRANDS)[number],
  ): Promise<ProductReviews> => {
    const orderIds = rows
      .map((r) => r.order_id)
      .filter((id): id is string => !!id)
    const [sizes, stats] = await Promise.all([
      sizesByOrder(productId, orderIds),
      rows.length === 0 ? getReviewStatsSnapshot() : Promise.resolve(null),
    ])

    const reviews: PublicReview[] = rows.map((r) => ({
      id: r.id,
      rating: r.rating,
      reviewText: r.review_text,
      photoUrls: r.photo_urls,
      createdAt: r.created_at,
      displayName: formatReviewerName(r.customer_name),
      verified: r.order_id !== null,
      size: r.order_id
        ? formatSizeLabel(sizes.get(r.order_id) ?? '') || null
        : null,
    }))
    const breakdown = ratingBreakdown(reviews)
    const brandStats = stats?.byBrand[brand]

    return {
      reviews,
      averageRating: breakdown.average,
      reviewCount: breakdown.total,
      breakdown,
      snippets: pickReviewSnippets(reviews),
      storeRating:
        brandStats && brandStats.count >= STORE_RATING_MIN_REVIEWS
          ? {
              average: brandStats.avg,
              count: brandStats.count,
              brandLabel: STOREFRONT_BRAND_LABELS[brand].toUpperCase(),
            }
          : null,
    }
  },
)

export const getProductReviews = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      productId: z.string().uuid(),
      brand: z.enum(STOREFRONT_BRANDS).default('spades'),
    }),
  )
  .handler(async ({ data }): Promise<ProductReviews> => {
    const rows = await resolveApprovedReviewRows(data.productId)
    return buildProductReviews(data.productId, rows, data.brand)
  })

export interface StorefrontReview {
  id: string
  rating: number
  reviewText: string | null
  customerName: string | null
  product: { id: string; name: string; slug: string; image: string | null }
}

export interface StorefrontReviews {
  reviews: StorefrontReview[]
  averageRating: number
  reviewCount: number
}

/** All approved reviews site-wide, for the /reviews page's "let customers speak for us" carousel. */
export const listStorefrontReviews = createServerFn({ method: 'GET' }).handler(
  async (): Promise<StorefrontReviews> => {
    const supabase = getSupabaseServerClient()

    const { data: reviews, error } = await supabase
      .from('reviews')
      .select('id, product_id, rating, review_text, customer_name')
      .eq('status', 'approved')
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) throw error

    const reviewCount = reviews.length
    const averageRating =
      reviewCount === 0
        ? 0
        : reviews.reduce((sum, r) => sum + r.rating, 0) / reviewCount

    const productIds = Array.from(new Set(reviews.map((r) => r.product_id)))
    const { data: products, error: productsError } =
      productIds.length > 0
        ? await supabase
            .from('products')
            .select('id, name, slug, images')
            .in('id', productIds)
        : { data: [], error: null }
    if (productsError) throw productsError

    const productsById = new Map(products.map((p) => [p.id, p]))

    return {
      reviews: reviews
        .filter((r) => productsById.has(r.product_id))
        .map((r) => {
          const product = productsById.get(r.product_id)!
          return {
            id: r.id,
            rating: r.rating,
            reviewText: r.review_text,
            customerName: r.customer_name,
            product: {
              id: product.id,
              name: product.name,
              slug: product.slug,
              image: product.images[0] ?? null,
            },
          }
        }),
      averageRating,
      reviewCount,
    }
  },
)
