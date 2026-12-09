import { useRouteContext, useRouterState } from '@tanstack/react-router'
import { MY_SIZE_OPTIONS } from '#/lib/storefront/card-sizes'
import type { MySize } from '#/lib/storefront/card-sizes'
import { setMySize, useMySize } from '#/lib/experiments/card-sizes'
import { trackStorefrontEvent } from '#/lib/analytics/storefront-event'

interface MySizeBarProps {
  /** Called after the saved size changes (the /products page also puts it
   *  in the URL so the server filters the whole catalog, not just one page). */
  onChange?: (size: MySize | null) => void
}

/**
 * Sticky "My size: All · S · M · L · XL · 2XL · 3XL" chip row — variant B
 * of the card-sizes A/B test only (hidden by CSS for A, see styles.css).
 * The choice is saved in localStorage and applies on every page until
 * changed; grids hide cards without that size in stock via CSS.
 */
export function MySizeBar({ onChange }: MySizeBarProps) {
  const mySize = useMySize()
  const { storefrontScope } = useRouteContext({ from: '__root__' })
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  function choose(size: MySize | null) {
    if (size === mySize) return
    setMySize(size)
    onChange?.(size)
    trackStorefrontEvent({
      eventType: 'size_filter_set',
      path: pathname,
      brand: storefrontScope.brand,
      metadata: { size: size ?? 'all' },
    })
  }

  const chip = (active: boolean) =>
    `shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition ${
      active
        ? 'border-neutral-950 bg-neutral-950 text-white dark:border-white dark:bg-white dark:text-neutral-950'
        : 'border-neutral-300 text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:text-neutral-300 dark:hover:border-neutral-500'
    }`

  return (
    <div className="ab-cs-b sticky top-0 z-20 hidden border-b border-neutral-200 bg-white/95 backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/95">
      <div className="mx-auto max-w-6xl px-4 py-2 sm:px-6">
        <div
          role="group"
          aria-label="My size"
          className="flex items-center gap-1.5 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <span className="mr-1 shrink-0 text-xs font-semibold text-neutral-900 dark:text-white">
            My size:
          </span>
          <button
            type="button"
            aria-pressed={mySize === null}
            onClick={() => choose(null)}
            className={chip(mySize === null)}
          >
            All
          </button>
          {MY_SIZE_OPTIONS.map((size) => (
            <button
              key={size}
              type="button"
              aria-pressed={mySize === size}
              onClick={() => choose(size)}
              className={chip(mySize === size)}
            >
              {size}
            </button>
          ))}
        </div>
        {mySize && (
          <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
            Showing products available in {mySize} ·{' '}
            <button
              type="button"
              onClick={() => choose(null)}
              className="underline underline-offset-2 hover:text-neutral-900 dark:hover:text-white"
            >
              Clear
            </button>
          </p>
        )}
      </div>
    </div>
  )
}
