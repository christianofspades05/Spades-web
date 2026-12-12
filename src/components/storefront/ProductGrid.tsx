import { ProductCard } from './ProductCard'
import {
  availableSizeTokens,
  hasAvailableSize,
  parseListingSizes,
} from '#/lib/storefront/card-sizes'
import { useCardSizesVariant, useMySize } from '#/lib/experiments/card-sizes'
import type {
  StorefrontListingProduct,
  WithSalePrice,
} from '#/server/products/queries'

interface ProductGridProps {
  products: (StorefrontListingProduct & Partial<WithSalePrice>)[]
  emptyMessage?: string
  columns?: 4 | 5
}

const LG_COLUMNS_CLASS_NAME: Record<4 | 5, string> = {
  4: 'lg:grid-cols-4',
  5: 'lg:grid-cols-5',
}

export function ProductGrid({
  products,
  emptyMessage = 'No products found.',
  columns = 4,
}: ProductGridProps) {
  if (products.length === 0) {
    return (
      <p className="py-16 text-center text-neutral-500 dark:text-neutral-400">
        {emptyMessage}
      </p>
    )
  }

  return (
    <>
      <ul
        className={`grid grid-cols-2 gap-x-6 sm:grid-cols-3 sm:gap-x-8 ${LG_COLUMNS_CLASS_NAME[columns]}`}
      >
        {products.map((product) => {
          const sizes = parseListingSizes(product.sizes)
          return (
            <li
              key={product.id}
              // Subgrid: the card's image / title / price / sizes share row
              // heights with the other cards in the same row, so they line
              // up. The list has no row gap (a parent gap leaks into every
              // subgrid row); pb-10 spaces the cards instead.
              className="row-span-4 grid grid-rows-subgrid gap-y-0 pb-10"
              // My size filter (card-sizes test, B): hidden by CSS when the
              // saved size isn't in stock. Sizeless products are never hidden.
              data-card-sizes={
                sizes.length > 0 ? availableSizeTokens(sizes) : undefined
              }
            >
              <ProductCard product={product} />
            </li>
          )
        })}
      </ul>
      <NoneInMySize products={products} />
    </>
  )
}

/** "None in your size here" when the My size filter hides every card. */
function NoneInMySize({ products }: Pick<ProductGridProps, 'products'>) {
  const variant = useCardSizesVariant()
  const mySize = useMySize()
  if (variant !== 'B' || !mySize) return null
  const anyVisible = products.some((p) => {
    const sizes = parseListingSizes(p.sizes)
    return sizes.length === 0 || hasAvailableSize(sizes, mySize)
  })
  if (anyVisible) return null
  return (
    <p className="py-6 text-center text-sm text-neutral-500 dark:text-neutral-400">
      Nothing here in {mySize} right now.
    </p>
  )
}
