import { useEffect, useRef, useState } from 'react'
import { Check, CreditCard, MapPin, User } from 'lucide-react'

/**
 * Progress indicator only (ff_checkout_stepper): ① Contact → ② Delivery →
 * ③ Payment over the existing single-page checkout. It never touches form
 * state, validation or submission: it watches the three existing sections
 * (by element id), highlights the one being filled in (scroll or focus),
 * ticks a step once its required fields are valid, and smooth-scrolls to a
 * section when tapped.
 */
export type CheckoutStep = 'contact' | 'delivery' | 'payment'

export const CHECKOUT_STEP_SECTION_IDS: Record<CheckoutStep, string> = {
  contact: 'checkout-step-contact',
  delivery: 'checkout-step-delivery',
  payment: 'checkout-step-payment',
}

const STEPS: { key: CheckoutStep; label: string; Icon: typeof User }[] = [
  { key: 'contact', label: 'Contact', Icon: User },
  { key: 'delivery', label: 'Delivery', Icon: MapPin },
  { key: 'payment', label: 'Payment', Icon: CreditCard },
]

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

export function CheckoutStepper({
  complete,
  onStepView,
  onStepClick,
}: {
  complete: Record<CheckoutStep, boolean>
  onStepView?: (step: CheckoutStep) => void
  onStepClick?: (step: CheckoutStep) => void
}) {
  const [current, setCurrent] = useState<CheckoutStep>('contact')
  const barRef = useRef<HTMLDivElement>(null)
  // While a tap-scroll is running, ignore scroll-driven updates so the
  // highlight doesn't flicker through the steps in between.
  const lockUntil = useRef(0)

  // Current step = the last section whose top has passed just below the
  // sticky bar. Cheap enough on scroll with rAF throttling.
  useEffect(() => {
    let frame = 0
    function update() {
      frame = 0
      if (Date.now() < lockUntil.current) return
      const offset = (barRef.current?.getBoundingClientRect().bottom ?? 0) + 24
      let next: CheckoutStep = 'contact'
      for (const step of STEPS) {
        const el = document.getElementById(CHECKOUT_STEP_SECTION_IDS[step.key])
        if (el && el.getBoundingClientRect().top <= offset) next = step.key
      }
      // At the very bottom of the page the payment section may never reach
      // the top (short pages) — treat reaching the end as being on it.
      const scrollable =
        document.documentElement.scrollHeight > window.innerHeight + 4
      if (
        scrollable &&
        window.scrollY > 0 &&
        window.innerHeight + window.scrollY >=
          document.documentElement.scrollHeight - 4
      ) {
        next = 'payment'
      }
      setCurrent(next)
    }
    function onScroll() {
      if (!frame) frame = window.requestAnimationFrame(update)
    }
    // Focusing a field moves the highlight to that field's section.
    function onFocusIn(event: FocusEvent) {
      const target = event.target as HTMLElement | null
      if (!target) return
      for (const step of STEPS) {
        const el = document.getElementById(CHECKOUT_STEP_SECTION_IDS[step.key])
        if (el?.contains(target)) {
          lockUntil.current = Date.now() + 600
          setCurrent(step.key)
          return
        }
      }
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [])

  const onStepViewRef = useRef(onStepView)
  onStepViewRef.current = onStepView
  useEffect(() => {
    onStepViewRef.current?.(current)
  }, [current])

  function goTo(step: CheckoutStep) {
    onStepClick?.(step)
    const el = document.getElementById(CHECKOUT_STEP_SECTION_IDS[step])
    if (!el) return
    const barHeight = barRef.current?.getBoundingClientRect().height ?? 0
    const top = el.getBoundingClientRect().top + window.scrollY - barHeight - 16
    lockUntil.current = Date.now() + 900
    setCurrent(step)
    window.scrollTo({
      top,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }

  const currentIndex = STEPS.findIndex((s) => s.key === current)

  return (
    <div
      ref={barRef}
      className="sticky top-0 z-20 -mx-6 mt-6 border-b border-neutral-200 bg-white/95 px-6 py-2 backdrop-blur sm:static sm:mx-0 sm:rounded-lg sm:border sm:px-4 sm:py-3 dark:border-neutral-800 dark:bg-neutral-950/95"
    >
      <ol className="flex items-center" aria-label="Checkout progress">
        {STEPS.map((step, index) => {
          const isCurrent = step.key === current
          const isDone = complete[step.key] && !isCurrent
          return (
            <li
              key={step.key}
              className="flex flex-1 items-center last:flex-none"
            >
              <button
                type="button"
                onClick={() => goTo(step.key)}
                aria-current={isCurrent ? 'step' : undefined}
                className="flex items-center gap-1.5 text-xs font-semibold sm:text-sm"
              >
                <span
                  className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] sm:size-7 ${
                    isCurrent
                      ? 'border-brand bg-brand text-white'
                      : isDone
                        ? 'border-green-600 bg-green-600 text-white'
                        : 'border-neutral-300 text-neutral-400 dark:border-neutral-700 dark:text-neutral-500'
                  }`}
                >
                  {isDone ? (
                    <Check className="size-3.5" aria-hidden="true" />
                  ) : (
                    <step.Icon className="size-3.5" aria-hidden="true" />
                  )}
                </span>
                <span
                  className={
                    isCurrent
                      ? 'text-neutral-950 dark:text-white'
                      : isDone
                        ? 'text-neutral-700 dark:text-neutral-300'
                        : 'text-neutral-400 dark:text-neutral-500'
                  }
                >
                  {step.label}
                </span>
                {isDone && <span className="sr-only">(done)</span>}
              </button>
              {index < STEPS.length - 1 && (
                <span
                  aria-hidden="true"
                  className={`mx-2 h-px flex-1 ${
                    complete[step.key]
                      ? 'bg-green-600'
                      : 'bg-neutral-200 dark:bg-neutral-800'
                  }`}
                />
              )}
            </li>
          )
        })}
      </ol>
      <p className="mt-1 text-[11px] text-neutral-500 sm:text-xs dark:text-neutral-400">
        Step {currentIndex + 1} of 3 · {STEPS[currentIndex].label}
      </p>
    </div>
  )
}
