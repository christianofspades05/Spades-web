import { useEffect, useRef, useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { useCart } from '#/lib/cart/CartContext'
import { activeFlagNames, useFeatureFlags } from '#/lib/feature-flags'
import type { FeatureFlags } from '#/lib/feature-flags'
import { trackStorefrontEvent } from '#/lib/analytics/storefront-event'
import { buttonSecondaryClassName, inputClassName } from './ui'

/**
 * "Have a code?" (ff_promo_link): a small text link under the order total
 * that expands the code input inline, replacing the always-open empty box.
 * The apply/remove logic is the page's own (passed in), so behavior is
 * identical to the old box.
 */
export function HaveACodeLink({
  value,
  onChange,
  onApply,
  applying,
  applyLabel,
  applyingLabel,
  placeholder,
  path,
  brand,
}: {
  value: string
  onChange: (value: string) => void
  onApply: () => void
  applying: boolean
  applyLabel: string
  applyingLabel: string
  placeholder: string
  path: string
  brand: string
}) {
  const flags = useFeatureFlags()
  const [open, setOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          setOpen(true)
          trackStorefrontEvent({
            eventType: 'promo_link_open',
            path,
            brand,
            metadata: { flags: activeFlagNames(flags) },
          })
          setTimeout(() => inputRef.current?.focus(), 0)
        }}
        className="mt-3 text-sm font-medium text-neutral-700 underline underline-offset-4 hover:text-neutral-950 dark:text-neutral-300 dark:hover:text-white"
      >
        Have a code?
      </button>
    )
  }

  // A plain div, not a <form>: checkout's whole page is already one form.
  return (
    <div className="mt-3 flex gap-2">
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          onApply()
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className={`${inputClassName} flex-1`}
      />
      <button
        type="button"
        onClick={onApply}
        disabled={applying}
        className={buttonSecondaryClassName}
      >
        {applying ? applyingLabel : applyLabel}
      </button>
    </div>
  )
}

/** Shown in the summary while an automatic store-wide sale is applied and
 *  no code is, so shoppers don't leave to hunt for one. */
export function SaleAppliedLine() {
  return (
    <p className="mt-2 text-sm font-medium text-green-700 dark:text-green-400">
      ✅ Sale prices applied
    </p>
  )
}

export function SecureCheckoutLine() {
  return (
    <p className="mt-2 text-center text-xs text-neutral-500 dark:text-neutral-400">
      🔒 Secure checkout · Easy exchange
    </p>
  )
}

export function trackPromoResult(
  ok: boolean,
  source: 'typed' | 'link',
  ctx: { path: string; brand: string; flags: FeatureFlags },
) {
  trackStorefrontEvent({
    eventType: ok ? 'promo_code_applied' : 'promo_code_failed',
    path: ctx.path,
    brand: ctx.brand,
    metadata: { source, flags: activeFlagNames(ctx.flags) },
  })
}

const CODE_COOKIE = 'promo_code'
const CODE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60
const ATTEMPTED_KEY = 'promo_code_attempted'

function readCodeCookie(): string | null {
  try {
    const match = document.cookie
      .split('; ')
      .find((c) => c.startsWith(`${CODE_COOKIE}=`))
    return match
      ? decodeURIComponent(match.slice(CODE_COOKIE.length + 1)) || null
      : null
  } catch {
    return null
  }
}

function writeCodeCookie(code: string | null) {
  try {
    document.cookie = code
      ? `${CODE_COOKIE}=${encodeURIComponent(code)}; path=/; max-age=${CODE_MAX_AGE_SECONDS}; samesite=lax`
      : `${CODE_COOKIE}=; path=/; max-age=0; samesite=lax`
  } catch {
    // ignore
  }
}

/**
 * `?code=XXXX` on any storefront URL (ff_promo_link): saves the code for 7
 * days and applies it automatically once the shopper is on the cart or
 * checkout page with items in the cart, with a small toast. Tried once per
 * code per cart contents per session, so a code that doesn't qualify yet
 * (e.g. a minimum spend) is retried only after the cart changes.
 */
export function PromoCodeAutoApply({ brand }: { brand: string }) {
  const flags = useFeatureFlags()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const { cart, applyDiscountCode } = useCart()
  const [toast, setToast] = useState<string | null>(null)
  const enabled = flags.ff_promo_link

  // Capture ?code= from any page.
  useEffect(() => {
    if (!enabled) return
    try {
      const code = new URLSearchParams(window.location.search)
        .get('code')
        ?.trim()
        .toUpperCase()
      if (code && /^[A-Z0-9_-]{2,40}$/.test(code)) writeCodeCookie(code)
    } catch {
      // ignore
    }
  }, [enabled, pathname])

  const itemsKey =
    cart?.items.map((i) => `${i.variant_id}x${i.quantity}`).join(',') ?? ''

  useEffect(() => {
    if (!enabled || !cart || cart.items.length === 0) return
    if (pathname !== '/cart' && pathname !== '/checkout') return
    if (cart.discount?.code) return
    const code = readCodeCookie()
    if (!code) return
    const attemptKey = `${code}|${cart.id}|${itemsKey}`
    try {
      if (window.sessionStorage.getItem(ATTEMPTED_KEY) === attemptKey) return
      window.sessionStorage.setItem(ATTEMPTED_KEY, attemptKey)
    } catch {
      // Without storage, still try (at most once per render of this key).
    }
    applyDiscountCode(code)
      .then(() => {
        setToast(`Code ${code} applied`)
        trackPromoResult(true, 'link', { path: pathname, brand, flags })
      })
      .catch(() => {
        trackPromoResult(false, 'link', { path: pathname, brand, flags })
      })
  }, [enabled, cart?.id, cart?.discount?.code, itemsKey, pathname])

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), 3000)
    return () => clearTimeout(id)
  }, [toast])

  if (!toast) return null
  return (
    <div
      role="status"
      className="fixed inset-x-0 top-4 z-60 mx-auto w-fit rounded-full bg-neutral-900 px-4 py-2 text-sm font-medium text-white shadow-lg dark:bg-white dark:text-neutral-900"
    >
      ✅ {toast}
    </div>
  )
}
