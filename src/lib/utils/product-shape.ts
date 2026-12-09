import type {
  StorefrontListingProduct,
  WithSalePrice,
} from '#/server/products/queries'
import type { ProductVariant, ProductWithVariants } from '#/types/entities'
import { normalizeSearchTerm } from '#/lib/utils/search'
import { sizesFromVariants } from '#/lib/storefront/card-sizes'

type VariantWithStock = ProductVariant & {
  inventory?: { quantity_available: number }[]
}

function hasPreOrderStock(variants: VariantWithStock[]): boolean {
  return variants.some((v) => v.is_pre_order && v.pre_order_available > 0)
}

/** Adapts a collection-query result (product + variants + inventory) into the shape ProductCard/ProductGrid expect. */
export function toListingProduct(
  p: ProductWithVariants & Partial<WithSalePrice>,
): StorefrontListingProduct & WithSalePrice {
  const variants = p.variants as VariantWithStock[]
  const prices = variants.map((v) => v.price_cents)
  const totalStock = variants.reduce(
    (sum, v) =>
      sum +
      (v.inventory ?? []).reduce((s, inv) => s + inv.quantity_available, 0),
    0,
  )

  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    name_search: normalizeSearchTerm(p.name),
    description: p.description,
    product_type: p.product_type,
    images: p.images,
    tags: p.tags,
    created_at: p.created_at,
    updated_at: p.updated_at,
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
