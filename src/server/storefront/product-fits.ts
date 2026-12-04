/**
 * "How Others Are Wearing It" gallery data for one product page: every
 * approved, active community fit tagged with this product (Instagram fits
 * and approved customer uploads alike), plus photos from approved reviews.
 *
 * Anon (RLS-scoped) client throughout: the "public read approved community
 * fits" policy means pending/rejected uploads can never come back from
 * here, and the select lists below deliberately leave out uploader_email,
 * uploader_ip_hash and customer/order ids.
 */
import { createServerOnlyFn } from '@tanstack/react-start'
import { getSupabaseServerClient } from '#/lib/supabase/server'
import type { Review } from '#/types/entities'
import {
  firstNameOf,
  reviewPhotoFits,
  sortProductFits,
} from '#/lib/storefront/product-fits'
import type {
  ProductFit,
  ProductFitProduct,
} from '#/lib/storefront/product-fits'

const MAX_FITS = 40

export const resolveProductFits = createServerOnlyFn(
  async (productId: string, reviews: Review[]): Promise<ProductFit[]> => {
    const supabase = getSupabaseServerClient()

    const { data: links, error: linksError } = await supabase
      .from('community_fit_products')
      .select('fit_id')
      .eq('product_id', productId)
      .limit(200)
    if (linksError) throw linksError

    let fits: ProductFit[] = []
    const fitIds = links.map((l) => l.fit_id)
    if (fitIds.length > 0) {
      const { data: rows, error } = await supabase
        .from('community_fits')
        .select(
          'id, image_url, extra_image_urls, handle, uploader_name, instagram_url, height_cm, body_type, size_worn, fit_feedback, verified_buyer, featured, caption, created_at',
        )
        .in('id', fitIds)
        .eq('is_active', true)
        .eq('status', 'approved')
        .order('created_at', { ascending: false })
        .limit(MAX_FITS)
      if (error) throw error

      // "Shop the look": every other product tagged on these fits.
      const visibleIds = rows.map((r) => r.id)
      const { data: allLinks, error: allLinksError } = visibleIds.length
        ? await supabase
            .from('community_fit_products')
            .select('fit_id, product_id, sort_order')
            .in('fit_id', visibleIds)
            .neq('product_id', productId)
            .order('sort_order', { ascending: true })
        : { data: [], error: null }
      if (allLinksError) throw allLinksError

      const otherIds = [...new Set(allLinks.map((l) => l.product_id))]
      const productsById = new Map<string, ProductFitProduct>()
      if (otherIds.length > 0) {
        const { data: products, error: productsError } = await supabase
          .from('products')
          .select('id, slug, name, images')
          .in('id', otherIds)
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

      fits = rows.map((row) => ({
        id: row.id,
        kind: 'fit' as const,
        images: [row.image_url, ...row.extra_image_urls],
        handle: row.handle,
        firstName: row.handle ? null : firstNameOf(row.uploader_name),
        instagramUrl: row.instagram_url,
        heightCm: row.height_cm,
        bodyType: row.body_type,
        sizeWorn: row.size_worn,
        fitFeedback: row.fit_feedback,
        verifiedBuyer: row.verified_buyer,
        featured: row.featured,
        caption: row.caption,
        createdAt: row.created_at,
        otherProducts: allLinks
          .filter((l) => l.fit_id === row.id)
          .map((l) => productsById.get(l.product_id))
          .filter((p): p is ProductFitProduct => p !== undefined),
      }))
    }

    return sortProductFits([...fits, ...reviewPhotoFits(reviews)])
  },
)
