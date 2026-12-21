/**
 * Approved-review stats for every product, from the product_review_stats
 * view (0145), read once into a 10-minute shared cache. Product cards on
 * collection/search/home pages look ratings up here in memory — one query
 * per 10 minutes site-wide, never one per product.
 */
import { createServerOnlyFn } from '@tanstack/react-start'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import {
  createSharedCache,
  DISPLAY_CONFIG_LOCAL_TTL_SECONDS,
} from '#/lib/utils/shared-cache'

export interface ProductRatingStats {
  count: number
  avg: number
}

export interface ReviewStatsSnapshot {
  byProduct: Record<string, ProductRatingStats | undefined>
  byBrand: Record<string, ProductRatingStats | undefined>
}

const CACHE_KEY = 'product-review-stats:v1'
const cache = createSharedCache<ReviewStatsSnapshot>(600, {
  localTtlSeconds: DISPLAY_CONFIG_LOCAL_TTL_SECONDS,
})

function isSnapshot(value: unknown): value is ReviewStatsSnapshot {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ReviewStatsSnapshot).byProduct === 'object' &&
    typeof (value as ReviewStatsSnapshot).byBrand === 'object'
  )
}

async function loadSnapshot(): Promise<ReviewStatsSnapshot> {
  // Public, non-personal aggregates — admin client so the store-wide total
  // also counts reviews on products that are currently hidden.
  const admin = getSupabaseAdminClient()
  const byProduct: Record<string, ProductRatingStats> = {}
  const sums: Record<string, { count: number; total: number }> = {}
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from('product_review_stats')
      .select('product_id, brand, review_count, avg_rating')
      .order('product_id')
      .range(from, from + PAGE - 1)
    if (error) throw error
    for (const row of data) {
      byProduct[row.product_id] = {
        count: row.review_count,
        avg: row.avg_rating,
      }
      const b = (sums[row.brand] ??= { count: 0, total: 0 })
      b.count += row.review_count
      b.total += row.review_count * row.avg_rating
    }
    if (data.length < PAGE) break
  }
  const byBrand: Record<string, ProductRatingStats> = {}
  for (const [brand, s] of Object.entries(sums)) {
    byBrand[brand] = { count: s.count, avg: s.count ? s.total / s.count : 0 }
  }
  return { byProduct, byBrand }
}

const EMPTY: ReviewStatsSnapshot = { byProduct: {}, byBrand: {} }

/** Never throws — ratings are decoration; a failure just hides them. */
export const getReviewStatsSnapshot = createServerOnlyFn(
  async (): Promise<ReviewStatsSnapshot> => {
    try {
      return await cache.get(CACHE_KEY, loadSnapshot, { isValid: isSnapshot })
    } catch (err) {
      console.error('Failed to load review stats:', err)
      return EMPTY
    }
  },
)
