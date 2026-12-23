import { z } from 'zod'
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { allowPublicCdnCacheForServerFn } from '#/server/http/public-cdn-cache'
import { getSupabaseServerClient } from '#/lib/supabase/server'
import {
  createSharedCache,
  DISPLAY_CONFIG_LOCAL_TTL_SECONDS,
} from '#/lib/utils/shared-cache'
import { manilaDateKey, seededShuffle } from '#/lib/storefront/daily-shuffle'

export interface StorefrontCommunityFit {
  id: string
  instagramUrl: string
  imageUrl: string
  handle: string
  /** Active Spades products tagged in the photo, in staff-chosen order. */
  products: StorefrontCommunityFitProduct[]
}

export interface StorefrontCommunityFitProduct {
  id: string
  slug: string
  name: string
  /** First product photo, for the small product row under the tile. */
  image: string | null
}

// Tag is what admin writes invalidate; the key carries a shape version so
// entries cached before a field was added are never read back.
const COMMUNITY_FITS_CACHE_TAG = 'storefront-community-fits'
const COMMUNITY_FITS_CACHE_KEY = `${COMMUNITY_FITS_CACHE_TAG}:v2`
// Same shared-cache + explicit-invalidation approach as storefront
// sections (see sections.ts): read on every Spades homepage load, only ever
// changed by an admin edit, and every admin write in
// server/admin/community-fits.ts calls invalidateCommunityFitsCache().
const communityFitsCache = createSharedCache<StorefrontCommunityFit[]>(300, {
  localTtlSeconds: DISPLAY_CONFIG_LOCAL_TTL_SECONDS,
})

function isCommunityFitArray(
  value: unknown,
): value is StorefrontCommunityFit[] {
  return (
    Array.isArray(value) &&
    value.every(
      (v) =>
        typeof v === 'object' &&
        v !== null &&
        'id' in v &&
        'imageUrl' in v &&
        'products' in v,
    )
  )
}

export function invalidateCommunityFitsCache(): Promise<void> {
  return communityFitsCache.invalidate([COMMUNITY_FITS_CACHE_TAG])
}

const fetchActiveCommunityFits = createServerOnlyFn(
  (): Promise<StorefrontCommunityFit[]> =>
    communityFitsCache.get(
      COMMUNITY_FITS_CACHE_KEY,
      async () => {
        // RLS-scoped anon client — the "public read approved community
        // fits" policy already limits this to active, approved rows; the
        // filters below just make that explicit. The homepage carousel is
        // Instagram posts only (each tile's @handle links to the post), so
        // customer photo uploads — which have no post — show on product
        // pages instead (see server/storefront/product-fits.ts).
        const supabase = getSupabaseServerClient()
        const { data: rows, error } = await supabase
          .from('community_fits')
          .select('id, instagram_url, image_url, handle')
          .eq('is_active', true)
          .eq('status', 'approved')
          .not('instagram_url', 'is', null)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: false })
          .limit(60)
        if (error) throw error
        const data = rows.flatMap((row) =>
          row.instagram_url
            ? [
                {
                  ...row,
                  instagram_url: row.instagram_url,
                  handle: row.handle ?? '',
                },
              ]
            : [],
        )
        if (data.length === 0) return []

        // RLS hides links of hidden fits, and products' own policy hides
        // anything not 'active' — so an archived/draft product just drops
        // off the tile rather than linking to a dead page. Small id lists
        // (at most 60 fits x 10 products), well within .in() limits.
        const { data: links, error: linksError } = await supabase
          .from('community_fit_products')
          .select('fit_id, product_id, sort_order')
          .in(
            'fit_id',
            data.map((row) => row.id),
          )
          .order('sort_order', { ascending: true })
        if (linksError) throw linksError

        const productIds = [...new Set(links.map((l) => l.product_id))]
        const productsById = new Map<string, StorefrontCommunityFitProduct>()
        if (productIds.length > 0) {
          const { data: products, error: productsError } = await supabase
            .from('products')
            .select('id, slug, name, images')
            .in('id', productIds)
            .eq('status', 'active')
          if (productsError) throw productsError
          for (const p of products) {
            productsById.set(p.id, {
              id: p.id,
              slug: p.slug,
              name: p.name,
              image: p.images[0] ?? null,
            })
          }
        }

        return data.map((row) => ({
          id: row.id,
          instagramUrl: row.instagram_url,
          imageUrl: row.image_url,
          handle: row.handle,
          products: links
            .filter((l) => l.fit_id === row.id)
            .map((l) => productsById.get(l.product_id))
            .filter((p) => p !== undefined),
        }))
      },
      { tags: [COMMUNITY_FITS_CACHE_TAG], isValid: isCommunityFitArray },
    ),
)

/** Active Community Fits for the Spades homepage carousel, shuffled into a
 *  new order each day (Manila time; same order for everyone that day).
 *  Never throws — a failure here hides the section rather than breaking
 *  the homepage. */
export const loadCommunityFits = createServerFn({ method: 'GET' })
  .validator(
    z
      .object({
        /** Only the first this-many (the homepage server render sends
         *  COMMUNITY_FITS_INITIAL; the browser fetches the rest). */
        limit: z.number().int().min(1).max(100).optional(),
      })
      .optional(),
  )
  .handler(async ({ data }): Promise<StorefrontCommunityFit[]> => {
    allowPublicCdnCacheForServerFn()
    try {
      const fits = await fetchActiveCommunityFits()
      const shuffled = seededShuffle(fits, `community-fits:${manilaDateKey()}`)
      return data?.limit ? shuffled.slice(0, data.limit) : shuffled
    } catch (err) {
      console.error('Failed to load community fits:', err)
      return []
    }
  })

/** Photos the homepage server render includes — two screens' worth on
 *  desktop (5 per screen), five on mobile. The carousel fetches the rest
 *  once it's near the screen (CommunityFitsSection's loadRest), so each
 *  full homepage render no longer carries all ~60 photos and their product
 *  thumbnails. */
export const COMMUNITY_FITS_INITIAL = 10
