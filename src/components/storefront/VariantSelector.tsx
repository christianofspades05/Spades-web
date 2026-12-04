import { useEffect, useMemo, useState } from 'react'
import { cn } from '#/lib/utils/cn'
import { compareSizes, formatSizeLabel } from '#/lib/utils/size-order'
import { useLanguage } from '#/lib/i18n/LanguageContext'
import type { ProductVariant } from '#/types/entities'

export type VariantWithStock = ProductVariant & {
  inventory: { quantity_available: number }[]
  salePriceCents?: number | null
}

const DIMENSIONS = ['size', 'color', 'style'] as const
type Dimension = (typeof DIMENSIONS)[number]

function stockOf(variant: VariantWithStock): number {
  return variant.inventory.reduce((sum, inv) => sum + inv.quantity_available, 0)
}

/** is_pre_order is an explicit staff choice and wins outright — a variant
 *  flagged pre-order is selectable based on pre-order availability alone,
 *  regardless of how much real stock happens to be on hand. */
function isSelectable(variant: VariantWithStock): boolean {
  return variant.is_pre_order
    ? variant.pre_order_available > 0
    : stockOf(variant) > 0
}

interface VariantSelectorProps {
  variants: VariantWithStock[]
  onVariantChange: (variant: VariantWithStock | undefined) => void
  /** Selects this size from outside (the fits gallery's "Shop this size").
   *  `nonce` changes on every request so picking the same size twice still
   *  re-applies it. */
  requestedSize?: { size: string; nonce: number }
}

/** "XXL" and "2XL" are the same size — compare on one spelling. */
export function sizeKey(size: string): string {
  const upper = size.trim().toUpperCase()
  const xs = /^(X+)L$/.exec(upper)
  return xs && xs[1].length > 1 ? `${xs[1].length}XL` : upper
}

export function VariantSelector({
  variants,
  onVariantChange,
  requestedSize,
}: VariantSelectorProps) {
  const { t } = useLanguage()
  const activeVariants = useMemo(
    () => variants.filter((v) => v.is_active),
    [variants],
  )

  const optionsByDimension = useMemo(() => {
    const options: Partial<Record<Dimension, string[]>> = {}
    for (const dim of DIMENSIONS) {
      const values = Array.from(
        new Set(
          activeVariants
            .map((v) => v[dim])
            .filter((v): v is string => Boolean(v)),
        ),
      )
      if (dim === 'size') values.sort(compareSizes)
      if (values.length > 0) options[dim] = values
    }
    return options
  }, [activeVariants])

  const [selected, setSelected] = useState<Partial<Record<Dimension, string>>>(
    () => {
      if (activeVariants.length === 1) {
        const only = activeVariants[0]
        return {
          ...(only.size ? { size: only.size } : {}),
          ...(only.color ? { color: only.color } : {}),
          ...(only.style ? { style: only.style } : {}),
        }
      }
      return {}
    },
  )

  const dimensions = Object.keys(optionsByDimension) as Dimension[]
  const allSelected = dimensions.every((dim) => selected[dim])

  const resolvedVariant = allSelected
    ? activeVariants.find((v) =>
        dimensions.every((dim) => v[dim] === selected[dim]),
      )
    : undefined

  useEffect(() => {
    onVariantChange(resolvedVariant)
  }, [resolvedVariant?.id])

  useEffect(() => {
    if (!requestedSize) return
    const match = optionsByDimension.size?.find(
      (value) => sizeKey(value) === sizeKey(requestedSize.size),
    )
    if (match) setSelected((prev) => ({ ...prev, size: match }))
  }, [requestedSize?.nonce])

  function isValueInStock(dim: Dimension, value: string): boolean {
    return activeVariants.some(
      (v) =>
        v[dim] === value &&
        dimensions.every(
          (d) => d === dim || !selected[d] || v[d] === selected[d],
        ) &&
        isSelectable(v),
    )
  }

  return (
    <div className="space-y-5">
      {dimensions.map((dim) => (
        <div key={dim}>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            {t.product[dim]}
          </p>
          <div className="flex flex-wrap gap-2">
            {optionsByDimension[dim]!.map((value) => {
              const isSelected = selected[dim] === value
              const inStock = isValueInStock(dim, value)
              return (
                <button
                  key={value}
                  type="button"
                  disabled={!inStock}
                  aria-label={
                    inStock
                      ? undefined
                      : `${dim === 'size' ? formatSizeLabel(value) : value}, sold out`
                  }
                  onClick={() =>
                    setSelected((prev) => ({ ...prev, [dim]: value }))
                  }
                  className={cn(
                    'rounded-full border px-4 py-1.5 text-sm font-medium transition',
                    isSelected
                      ? 'border-neutral-950 bg-neutral-950 text-white dark:border-white dark:bg-white dark:text-neutral-950'
                      : 'border-neutral-300 text-neutral-700 hover:border-neutral-900 dark:border-neutral-700 dark:text-neutral-300 dark:hover:border-white',
                    !inStock &&
                      'cursor-not-allowed border-neutral-200 bg-neutral-50 text-neutral-400 hover:border-neutral-200 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-600 dark:hover:border-neutral-800',
                  )}
                >
                  <span className={inStock ? undefined : 'line-through'}>
                    {dim === 'size' ? formatSizeLabel(value) : value}
                  </span>
                  {!inStock && (
                    <span className="ml-1.5 text-[11px] font-normal">
                      Sold out
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
