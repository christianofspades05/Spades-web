import { useEffect, useState } from 'react'
import type { RefObject } from 'react'
import { buttonPrimaryClassName } from './ui'

/**
 * Mobile sticky Add to cart bar for product pages (ff_bottom_nav, which
 * hides the bottom tab bar here). Appears once the shopper scrolls past the
 * buy box: price + chosen size + one button. With no size picked yet, the
 * button scrolls back up to the size picker instead.
 */
export function StickyAddToCart({
  buyBoxRef,
  priceLabel,
  sizeLabel,
  buttonLabel,
  canAdd,
  busy,
  onAdd,
}: {
  buyBoxRef: RefObject<HTMLDivElement | null>
  priceLabel: string | null
  sizeLabel: string | null
  buttonLabel: string
  canAdd: boolean
  busy: boolean
  onAdd: () => void
}) {
  const [show, setShow] = useState(false)

  // Shown once the buy box has scrolled up and off screen (not while it's
  // still below the fold on first load). A rAF-throttled scroll check
  // rather than IntersectionObserver, which missed fast programmatic and
  // momentum scrolls past the box in testing.
  useEffect(() => {
    let frame = 0
    function check() {
      frame = 0
      const el = buyBoxRef.current
      setShow(Boolean(el) && el!.getBoundingClientRect().bottom < 0)
    }
    function onScroll() {
      if (!frame) frame = window.requestAnimationFrame(check)
    }
    check()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [buyBoxRef])

  if (!show) return null

  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-neutral-200 bg-white/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden dark:border-neutral-800 dark:bg-neutral-950/95">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          {priceLabel && (
            <p className="text-sm font-semibold text-neutral-900 dark:text-white">
              {priceLabel}
            </p>
          )}
          <p className="truncate text-xs text-neutral-500 dark:text-neutral-400">
            {sizeLabel ? `Size ${sizeLabel}` : 'Select a size'}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (canAdd) {
              onAdd()
            } else {
              buyBoxRef.current?.scrollIntoView({
                behavior: 'smooth',
                block: 'center',
              })
            }
          }}
          className={`${buttonPrimaryClassName} shrink-0 px-6! py-3!`}
        >
          {buttonLabel}
        </button>
      </div>
    </div>
  )
}
