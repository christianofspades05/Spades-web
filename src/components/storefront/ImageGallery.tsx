import { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '#/lib/utils/cn'
import { optimizedImageUrl } from '#/lib/utils/image-optimize'

interface ImageGalleryProps {
  images: string[]
  alt: string
}

/** A swipe counts once the finger has moved this share of the width (or
 *  flicked quickly, see FLICK_PX_PER_MS). */
const SWIPE_THRESHOLD = 0.15
const FLICK_PX_PER_MS = 0.4

export function ImageGallery({ images, alt }: ImageGalleryProps) {
  const [activeIndex, setActiveIndex] = useState(0)
  // Live finger offset in px while dragging (0 when not dragging).
  const [dragX, setDragX] = useState(0)
  const [dragging, setDragging] = useState(false)
  const frameRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    pointerId: number
    startX: number
    startY: number
    startTime: number
    axis: 'x' | 'y' | null
  } | null>(null)

  if (images.length === 0) {
    return (
      <div className="flex aspect-square items-center justify-center rounded-xl bg-neutral-100 text-neutral-400 dark:bg-neutral-900 dark:text-neutral-600">
        No image
      </div>
    )
  }

  const count = images.length

  function showPrevious() {
    setActiveIndex((i) => (i - 1 + count) % count)
  }

  function showNext() {
    setActiveIndex((i) => (i + 1) % count)
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (count < 2 || event.pointerType === 'mouse') return
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: performance.now(),
      axis: null,
    }
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.pointerId !== event.pointerId) return
    const dx = event.clientX - d.startX
    const dy = event.clientY - d.startY
    if (d.axis === null) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
      // Mostly vertical: let the page scroll and stop tracking.
      d.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
      if (d.axis === 'y') {
        drag.current = null
        return
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      setDragging(true)
    }
    // Resist past the first/last photo instead of sliding into nothing.
    const atEdge =
      (activeIndex === 0 && dx > 0) || (activeIndex === count - 1 && dx < 0)
    setDragX(atEdge ? dx / 3 : dx)
  }

  function onPointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current
    drag.current = null
    if (!d || d.pointerId !== event.pointerId || d.axis !== 'x') return
    const width = frameRef.current?.offsetWidth ?? 1
    const dx = event.clientX - d.startX
    const velocity = Math.abs(dx) / Math.max(1, performance.now() - d.startTime)
    const passed =
      Math.abs(dx) > width * SWIPE_THRESHOLD || velocity > FLICK_PX_PER_MS
    if (passed && dx < 0 && activeIndex < count - 1) {
      setActiveIndex(activeIndex + 1)
    } else if (passed && dx > 0 && activeIndex > 0) {
      setActiveIndex(activeIndex - 1)
    }
    setDragging(false)
    setDragX(0)
  }

  return (
    <div>
      <div
        ref={frameRef}
        className="relative aspect-square touch-pan-y overflow-hidden rounded-xl bg-neutral-100 select-none dark:bg-neutral-900"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        aria-roledescription="carousel"
      >
        <div
          className={cn(
            'flex h-full',
            !dragging &&
              'transition-transform duration-300 ease-out motion-reduce:transition-none',
          )}
          style={{
            transform: `translateX(calc(${-activeIndex * 100}% + ${dragX}px))`,
          }}
        >
          {images.map((image, index) => (
            <img
              key={image}
              src={optimizedImageUrl(image, 1200)}
              alt={index === activeIndex ? alt : ''}
              aria-hidden={index === activeIndex ? undefined : true}
              // The current photo and its neighbours load right away; the
              // rest only once the shopper gets near them.
              loading={Math.abs(index - activeIndex) <= 1 ? 'eager' : 'lazy'}
              draggable={false}
              className="h-full w-full shrink-0 object-cover"
            />
          ))}
        </div>
        {count > 1 && (
          <>
            <button
              type="button"
              onClick={showPrevious}
              aria-label="Previous image"
              className="absolute top-1/2 left-3 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-neutral-900 shadow-sm transition hover:bg-white"
            >
              <ChevronLeft size={20} />
            </button>
            <button
              type="button"
              onClick={showNext}
              aria-label="Next image"
              className="absolute top-1/2 right-3 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-neutral-900 shadow-sm transition hover:bg-white"
            >
              <ChevronRight size={20} />
            </button>
            <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center gap-1.5 md:hidden">
              {images.map((image, index) => (
                <span
                  key={image}
                  className={cn(
                    'h-1.5 rounded-full bg-white shadow transition-all',
                    index === activeIndex
                      ? 'w-4 opacity-100'
                      : 'w-1.5 opacity-60',
                  )}
                />
              ))}
            </div>
          </>
        )}
      </div>
      {count > 1 && (
        <div className="mt-3 flex gap-3 overflow-x-auto">
          {images.map((image, index) => (
            <button
              key={image}
              type="button"
              onClick={() => setActiveIndex(index)}
              className={cn(
                'h-16 w-16 shrink-0 overflow-hidden rounded-lg border-2',
                index === activeIndex
                  ? 'border-neutral-900 dark:border-white'
                  : 'border-transparent',
              )}
            >
              <img
                src={optimizedImageUrl(image, 128)}
                alt=""
                loading="lazy"
                className="h-full w-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
