/**
 * Shipping shown before checkout (product page, cart page, added-to-cart
 * popup). Every number comes from getShippingQuote → shipping.ts, the same
 * rates checkout charges. PH visitors only — international fees depend on
 * the destination's market settings and are shown at checkout.
 *
 * First paint (server render) always shows the generic "₱60 Metro Manila ·
 * ₱80–100 provincial" line, since product pages are CDN-cached and can't
 * vary per visitor. A saved region (cookie) swaps in the exact fee right
 * after hydration, inside the same one-line box, so nothing below moves.
 */
import { useCallback, useEffect, useId, useState } from 'react'
import { Truck } from 'lucide-react'
import { useCurrency } from '#/lib/currency/CurrencyContext'
import {
  SHIPPING_REGION_CHANGE_EVENT,
  getShippingQuote,
  quoteRegionFromAddress,
  readSavedQuoteRegion,
  saveQuoteRegion,
} from '#/lib/checkout/shipping-quote'
import type { QuoteRegion, ShippingQuote } from '#/lib/checkout/shipping-quote'
import { SHIPPING_ZONES, SHIPPING_ZONE_LABELS } from '#/lib/checkout/shipping'
import type { ShippingZone } from '#/lib/checkout/shipping'
import { trackStorefrontEvent } from '#/lib/analytics/storefront-event'
import { cn } from '#/lib/utils/cn'

/** The visitor's saved shipping region (cookie), or null. Null during the
 *  server render and first client render, so hydration always matches. */
export function useSavedShippingRegion(): [
  QuoteRegion | null,
  (region: QuoteRegion) => void,
] {
  const [region, setRegion] = useState<QuoteRegion | null>(null)
  useEffect(() => {
    const sync = () => setRegion(readSavedQuoteRegion())
    sync()
    window.addEventListener(SHIPPING_REGION_CHANGE_EVENT, sync)
    return () => window.removeEventListener(SHIPPING_REGION_CHANGE_EVENT, sync)
  }, [])
  const save = useCallback((next: QuoteRegion) => {
    saveQuoteRegion(next)
    setRegion(next)
  }, [])
  return [region, save]
}

/** "₱60" for whole PHP amounts; the shopper's display currency otherwise. */
export function useShippingFormatter(): (cents: number) => string {
  const { currency, formatPrice } = useCurrency()
  return useCallback(
    (cents: number) =>
      currency === 'PHP' && cents % 100 === 0
        ? `₱${(cents / 100).toLocaleString('en-PH')}`
        : formatPrice(cents),
    [currency, formatPrice],
  )
}

function quoteMetadata(quote: ShippingQuote, source: string) {
  return quote.known
    ? {
        known: true,
        zone: quote.zone,
        province: quote.province,
        shipping_cents: quote.feeCents,
        source,
      }
    : {
        known: false,
        shipping_cents_min: quote.minFeeCents,
        shipping_cents_max: quote.maxFeeCents,
        source,
      }
}

const ZONE_SHORT: Record<ShippingZone, string> = {
  metro_manila: 'NCR',
  luzon: 'Luzon',
  visayas: 'Visayas',
  mindanao: 'Mindanao',
}

/** Four-button region picker (no address, nothing personal). */
export function ShippingRegionPicker({
  value,
  onPick,
  className,
}: {
  value: ShippingZone | null
  onPick: (zone: ShippingZone) => void
  className?: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Ship to"
      className={cn('grid grid-cols-4 gap-1.5', className)}
    >
      {SHIPPING_ZONES.map((zone) => (
        <button
          key={zone}
          type="button"
          role="radio"
          aria-checked={value === zone}
          aria-label={SHIPPING_ZONE_LABELS[zone]}
          onClick={() => onPick(zone)}
          className={cn(
            'rounded-md border px-1 py-1.5 text-xs font-medium transition',
            value === zone
              ? 'border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-950'
              : 'border-neutral-300 text-neutral-700 hover:border-neutral-900 dark:border-neutral-700 dark:text-neutral-300 dark:hover:border-white',
          )}
        >
          {ZONE_SHORT[zone]}
        </button>
      ))}
    </div>
  )
}

function regionName(region: QuoteRegion): string {
  const zone = SHIPPING_ZONE_LABELS[region.zone]
  return region.province && region.province !== zone
    ? `${region.province} (${zone})`
    : zone
}

/** Product page: one compact line next to Add to cart. */
export function ProductShippingLine({
  productId,
  path,
  brand,
}: {
  productId: string
  path: string
  brand: string
}) {
  const { browsingCountry } = useCurrency()
  const fmt = useShippingFormatter()
  const [region, setRegion] = useSavedShippingRegion()
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerId = useId()
  const isPh = browsingCountry === 'PH'

  const quote = getShippingQuote({ region, subtotalCents: 0 })

  useEffect(() => {
    if (!isPh) return
    trackStorefrontEvent({
      eventType: 'shipping_estimate_view',
      path,
      brand,
      productId,
      metadata: quoteMetadata(quote, 'product_page'),
      onceKey: `${productId}:${region?.zone ?? 'unknown'}`,
    })
  }, [productId, region?.zone, isPh])

  if (!isPh) return null

  function pick(zone: ShippingZone) {
    // A picked zone replaces any province remembered from checkout — the
    // picker is zone-level only.
    const next: QuoteRegion = { zone }
    setRegion(next)
    setPickerOpen(false)
    const q = getShippingQuote({ region: next, subtotalCents: 0 })
    trackStorefrontEvent({
      eventType: 'shipping_region_selected',
      path,
      brand,
      productId,
      metadata: quoteMetadata(q, 'product_page'),
    })
  }

  // Two fixed rows: row 1 reserves two lines (min-h-10) so swapping the
  // generic line for the exact fee after hydration never moves anything.
  return (
    <div className="mt-4 text-sm text-neutral-700 dark:text-neutral-300">
      <div className="flex items-start gap-2">
        <Truck
          className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="min-h-10 leading-5" aria-live="polite">
            {quote.known ? (
              <>
                Shipping to {regionName(region!)}:{' '}
                <span className="font-semibold">{fmt(quote.feeCents)}</span>
              </>
            ) : (
              <>
                Shipping{' '}
                <span className="font-semibold">
                  {fmt(quote.metroManilaCents)}
                </span>{' '}
                Metro Manila ·{' '}
                <span className="font-semibold">
                  {fmt(quote.provincialMinCents)}–
                  {fmt(quote.provincialMaxCents).replace(/^₱/, '')}
                </span>{' '}
                provincial
              </>
            )}
          </p>
          <p className="text-xs leading-5 text-neutral-500 dark:text-neutral-400">
            J&amp;T, {quote.known ? quote.deliveryDays : '2–10'} days · Free on{' '}
            {fmt(quote.freeShippingThresholdCents)}+ ·{' '}
            <button
              type="button"
              aria-expanded={pickerOpen}
              aria-controls={pickerId}
              onClick={() => setPickerOpen((o) => !o)}
              className="font-medium text-neutral-900 underline underline-offset-2 dark:text-white"
            >
              {quote.known ? 'Change' : 'Set region'}
            </button>
          </p>
          {pickerOpen && (
            <div id={pickerId} className="mt-2">
              <ShippingRegionPicker
                value={region?.zone ?? null}
                onPick={pick}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** Free-shipping progress bar (cart page, popup). Hidden once it applies
 *  or when the applied code excludes free shipping. */
export function FreeShippingBar({
  quote,
  dark = false,
  className,
}: {
  quote: ShippingQuote
  dark?: boolean
  className?: string
}) {
  const fmt = useShippingFormatter()
  const threshold = quote.freeShippingThresholdCents
  const remaining = quote.remainingForFreeCents
  const reached = quote.isFree
  if (remaining == null && !reached) return null
  const pct = reached
    ? 100
    : Math.max(4, Math.min(100, ((threshold - remaining!) / threshold) * 100))
  return (
    <div className={className}>
      <p
        className={cn(
          'text-center text-xs font-medium',
          dark ? 'text-neutral-300' : 'text-neutral-700 dark:text-neutral-300',
        )}
      >
        {reached
          ? 'You’ve got free shipping!'
          : `Add ${fmt(remaining!)} more for free shipping`}
      </p>
      <div
        className={cn(
          'mt-1.5 h-1.5 overflow-hidden rounded-full',
          dark ? 'bg-neutral-700' : 'bg-neutral-200 dark:bg-neutral-800',
        )}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-label="Progress to free shipping"
      >
        <div
          className="h-full rounded-full bg-green-600 transition-[width] duration-500"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

/** Cart page: Shipping (estimate) line with an inline region picker. The
 *  caller renders Subtotal / Discount above and the estimated total below,
 *  using `quote` from useCartShippingQuote. */
export function useCartShippingQuote({
  subtotalCents,
  excludeFreeShipping,
}: {
  subtotalCents: number
  excludeFreeShipping: boolean
}): {
  quote: ShippingQuote
  region: QuoteRegion | null
  setRegion: (region: QuoteRegion) => void
  isPh: boolean
} {
  const { browsingCountry } = useCurrency()
  const [region, setRegion] = useSavedShippingRegion()
  const quote = getShippingQuote({ region, subtotalCents, excludeFreeShipping })
  return { quote, region, setRegion, isPh: browsingCountry === 'PH' }
}

export function CartShippingLine({
  quote,
  region,
  onPick,
  labelClassName = 'text-neutral-600 dark:text-neutral-400',
}: {
  quote: ShippingQuote
  region: QuoteRegion | null
  onPick: (zone: ShippingZone) => void
  labelClassName?: string
}) {
  const fmt = useShippingFormatter()
  const [pickerOpen, setPickerOpen] = useState(false)
  return (
    <div className="mt-2">
      <div className="flex items-start justify-between gap-3">
        <span className={labelClassName}>
          Shipping
          {quote.known && (
            <span className="text-xs"> ({regionName(region!)})</span>
          )}{' '}
          <button
            type="button"
            onClick={() => setPickerOpen((o) => !o)}
            aria-expanded={pickerOpen}
            className="text-xs text-neutral-900 underline underline-offset-2 dark:text-white"
          >
            {quote.known ? 'Change' : 'Set region'}
          </button>
        </span>
        <span className="text-right font-medium text-neutral-900 dark:text-white">
          {quote.isFree ? (
            'Free'
          ) : quote.known ? (
            fmt(quote.feeCents)
          ) : (
            <span className="text-sm font-normal text-neutral-600 dark:text-neutral-400">
              {fmt(quote.minFeeCents)}–
              {fmt(quote.maxFeeCents).replace(/^₱/, '')}, set at checkout
            </span>
          )}
        </span>
      </div>
      {pickerOpen && (
        <ShippingRegionPicker
          className="mt-2"
          value={region?.zone ?? null}
          onPick={(zone) => {
            onPick(zone)
            setPickerOpen(false)
          }}
        />
      )}
      {quote.known && !quote.isFree && (
        <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
          J&amp;T, {quote.deliveryDays} days
          {quote.zone === 'metro_manila' &&
            ' · Same-day Lalamove also available at checkout'}
          {quote.codSurchargeCents === 0 && ' · Same fee for COD or online'}
        </p>
      )}
    </div>
  )
}

export { quoteMetadata }

/**
 * Checkout: remembers the shopper's real region for next time, and makes a
 * shipping change visible instead of silent — if the fee differs from the
 * estimate they saw on the product page / cart (or changes as they edit the
 * address), it flashes and says so.
 */
export function CheckoutShippingChangeNotice({
  shippingCents,
  region,
  province,
  discountedSubtotalCents,
  excludeFreeShipping,
}: {
  /** Standard-shipping fee checkout is about to charge (PH), or null while
   *  no region is picked. */
  shippingCents: number | null
  region: string
  province: string
  discountedSubtotalCents: number
  excludeFreeShipping: boolean
}) {
  const fmt = useShippingFormatter()
  // The estimate shown before checkout, captured once on arrival (before
  // this component overwrites the cookie with the real address below).
  const [arrival, setArrival] = useState<QuoteRegion | null | undefined>(
    undefined,
  )
  const [previous, setPrevious] = useState<number | null>(null)
  const [change, setChange] = useState<{ from: number; to: number } | null>(
    null,
  )
  const [flash, setFlash] = useState(false)

  useEffect(() => {
    setArrival(readSavedQuoteRegion())
  }, [])

  useEffect(() => {
    if (arrival === undefined || shippingCents == null) return
    const addressRegion = quoteRegionFromAddress(region, province)
    if (addressRegion) saveQuoteRegion(addressRegion)

    const before =
      previous ??
      (arrival
        ? (() => {
            const q = getShippingQuote({
              region: arrival,
              subtotalCents: discountedSubtotalCents,
              excludeFreeShipping,
            })
            return q.known ? q.feeCents : null
          })()
        : null)
    if (before != null && before !== shippingCents) {
      setChange({ from: before, to: shippingCents })
      setFlash(true)
      const timer = window.setTimeout(() => setFlash(false), 1500)
      setPrevious(shippingCents)
      return () => window.clearTimeout(timer)
    }
    setPrevious(shippingCents)
  }, [shippingCents, arrival, region, province])

  if (!change || change.to === change.from) return null
  const zoneLabel = region
    ? SHIPPING_ZONE_LABELS[quoteRegionFromAddress(region, province)!.zone]
    : ''
  return (
    <p
      role="status"
      className={cn(
        'mt-3 rounded-md border px-3 py-2 text-sm transition-colors duration-700',
        flash
          ? 'border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-500 dark:bg-amber-900/40 dark:text-amber-200'
          : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300',
      )}
    >
      Shipping updated for {province || zoneLabel}
      {province && zoneLabel ? ` (${zoneLabel})` : ''}:{' '}
      <span className="line-through opacity-70">{fmt(change.from)}</span> →{' '}
      <span className="font-semibold">
        {change.to === 0 ? 'Free' : fmt(change.to)}
      </span>
    </p>
  )
}
