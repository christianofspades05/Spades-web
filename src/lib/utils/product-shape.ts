import type {
  GridProduct,
  StorefrontListingProduct,
  WithSalePrice,
} from '#/server/products/queries'
import { sizesFromVariants } from '#/lib/storefront/card-sizes'

function hasPreOrderStock(variants: GridProduct['variants']): boolean {
  return variants.some((v) => v.is_pre_order && v.pre_order_available > 0)
}

/** Adapts a collection-query result (product + variants + inventory) into the shape ProductCard/ProductGrid expect. */
export function toListingProduct(
  p: GridProduct & Partial<WithSalePrice>,
): StorefrontListingProduct & WithSalePrice {
  const variants = p.variants
  const prices = variants.map((v) => v.price_cents)
  const totalStock = variants.reduce(
    (sum, v) =>
      sum + v.inventory.reduce((s, inv) => s + inv.quantity_available, 0),
    0,
  )

  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    product_type: p.product_type,
    images: p.images,
    tags: p.tags,
    created_at: p.created_at,
    min_price_cents: prices.length ? Math.min(...prices) : 0,
    total_stock: totalStock,
    brand: p.brand,
    has_pre_order_stock: hasPreOrderStock(variants),
    sizes: sizesFromVariants(variants),
    salePriceCents: p.salePriceCents ?? null,
    saleTitle: p.saleTitle ?? null,
    ...(p.ratingCount != null && p.ratingAvg != null
      ? { ratingAvg: p.ratingAvg, ratingCount: p.ratingCount }
      : {}),
  }
}
