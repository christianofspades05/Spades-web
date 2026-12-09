import { compareSizes, sizeKey } from '#/lib/utils/size-order'

/** One size of a product, as shown on product cards. Same shape as the
 *  `sizes` column of storefront_product_listing (migration 0151). */
export interface ListingSize {
  /** Normalized label: XXL -> 2XL, XXXL -> 3XL. */
  size: string
  /** In stock (summed across locations) or open for pre-order. */
  available: boolean
  /** 1–2 real pieces left. */
  low: boolean
  /** How many are left when `low`, else null. */
  left: number | null
  /** Available only through pre-order. */
  preorder: boolean
}

/** Sizes offered in the "My size" filter. */
export const MY_SIZE_OPTIONS = ['S', 'M', 'L', 'XL', '2XL', '3XL'] as const
export type MySize = (typeof MY_SIZE_OPTIONS)[number]

export function isMySize(value: unknown): value is MySize {
  return (
    typeof value === 'string' &&
    (MY_SIZE_OPTIONS as readonly string[]).includes(value)
  )
}

/** Validates the view's jsonb (or anything else) into sorted ListingSizes. */
export function parseListingSizes(value: unknown): ListingSize[] {
  if (!Array.isArray(value)) return []
  const sizes: ListingSize[] = []
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue
    const r = raw as Record<string, unknown>
    if (typeof r.size !== 'string' || !r.size.trim()) continue
    sizes.push({
      size: sizeKey(r.size),
      available: r.available === true,
      low: r.low === true,
      left: typeof r.left === 'number' ? r.left : null,
      preorder: r.preorder === true,
    })
  }
  return sizes.sort((a, b) => compareSizes(a.size, b.size))
}

interface VariantLike {
  size: string | null
  is_active: boolean
  is_pre_order: boolean
  pre_order_available: number
  inventory?: { quantity_available: number }[]
}

/** Same result as the view's `sizes` column, from already-loaded variants
 *  (home/collection grids load product + variants + inventory). */
export function sizesFromVariants(variants: VariantLike[]): ListingSize[] {
  const bySize = new Map<string, { qty: number; preorder: boolean }>()
  for (const v of variants) {
    if (!v.is_active || !v.size?.trim()) continue
    const key = sizeKey(v.size)
    const qty = Math.max(
      0,
      (v.inventory ?? []).reduce((sum, inv) => sum + inv.quantity_available, 0),
    )
    const entry = bySize.get(key) ?? { qty: 0, preorder: false }
    entry.qty += qty
    entry.preorder ||= v.is_pre_order && v.pre_order_available > 0
    bySize.set(key, entry)
  }
  return Array.from(bySize.entries())
    .map(([size, { qty, preorder }]) => {
      const low = qty >= 1 && qty <= 2
      return {
        size,
        available: qty > 0 || preorder,
        low,
        left: low ? qty : null,
        preorder: qty <= 0 && preorder,
      }
    })
    .sort((a, b) => compareSizes(a.size, b.size))
}

export interface CardSizeSummary {
  /** Available sizes only, S -> 3XL. Never sold-out ones. */
  available: ListingSize[]
  /** Every size is available: show a compact range instead of chips. */
  rangeLabel: string | null
  /** 1–2 sizes left out of more. */
  fewLeft: boolean
  /** At most one "Only N left in X" line. */
  lowStock: { size: string; left: number } | null
}

/** What a product card shows under the price. Null when there's nothing to
 *  show (no sizes, or fully sold out — the card's own badge covers that). */
export function summarizeCardSizes(
  sizes: ListingSize[],
): CardSizeSummary | null {
  const available = sizes.filter((s) => s.available)
  if (available.length === 0) return null

  const allAvailable = available.length === sizes.length
  const rangeLabel =
    allAvailable && sizes.length >= 3
      ? `${available[0].size}–${available[available.length - 1].size}`
      : null

  const lowest = available
    .filter((s) => s.low && s.left !== null && !s.preorder)
    .sort((a, b) => a.left! - b.left!)
    .at(0)

  return {
    available,
    rangeLabel,
    fewLeft: !allAvailable && available.length <= 2,
    lowStock: lowest ? { size: lowest.size, left: lowest.left! } : null,
  }
}

/** Space-separated available sizes, for the grid's CSS "My size" filter
 *  (`[data-card-sizes~="L"]`). */
export function availableSizeTokens(sizes: ListingSize[]): string {
  return sizes
    .filter((s) => s.available)
    .map((s) => s.size)
    .join(' ')
}

export function hasAvailableSize(sizes: ListingSize[], size: string): boolean {
  const key = sizeKey(size)
  return sizes.some((s) => s.available && s.size === key)
}
