/**
 * Shipping estimate shown BEFORE checkout — product page, cart page and the
 * added-to-cart popup — so the fee at checkout is never a surprise.
 *
 * Never holds a rate of its own: every number comes from shipping.ts, the
 * same module checkout and place-order.ts charge from
 * (phShippingCostCentsForZone / FREE_SHIPPING_THRESHOLD_CENTS). For the same
 * zone + province + subtotal, the quote here equals what checkout shows.
 *
 * PH-domestic only. International shoppers see their fee at checkout (it
 * depends on per-market settings and exchange rates).
 */
import {
  FREE_SHIPPING_THRESHOLD_CENTS,
  SHIPPING_ZONES,
  SHIPPING_ZONE_DELIVERY_DAYS,
  SHIPPING_ZONE_LABELS,
  SHIPPING_ZONE_RATE_CENTS,
  phBaseRateCents,
  phProvincialRateRangeCents,
  phShippingCostCentsForZone,
  shippingZoneForRegion,
} from '#/lib/checkout/shipping'
import type { ShippingZone } from '#/lib/checkout/shipping'

export interface QuoteRegion {
  zone: ShippingZone
  /** Exact province name (title case, from ph-address.json) when known —
   *  only matters for the few provinces with their own rate (Palawan,
   *  Romblon, Mountain Province). */
  province?: string
}

export type QuotePaymentMethod = 'cod' | 'online'

export interface ShippingQuoteInput {
  region?: QuoteRegion | null
  /** Subtotal after discounts, PHP cents — the amount the free-shipping
   *  rule is checked against (same as checkout). 0 on the product page. */
  subtotalCents: number
  /** Accepted so callers don't need to change if COD and online ever get
   *  different fees again. Today both pay the same fee. */
  paymentMethod?: QuotePaymentMethod
  /** discounts.excludes_free_shipping on the applied code. */
  excludeFreeShipping?: boolean
}

interface QuoteBase {
  freeShippingThresholdCents: number
  /** Still needed to reach free shipping, or null once it already applies
   *  (or the applied code excludes free shipping). */
  remainingForFreeCents: number | null
  /** COD minus online fee. 0 today — kept so the UI can show a difference
   *  if one is ever reintroduced. */
  codSurchargeCents: number
}

export interface KnownShippingQuote extends QuoteBase {
  known: true
  zone: ShippingZone
  zoneLabel: string
  province: string | null
  /** What checkout will charge for standard (J&T) delivery. */
  feeCents: number
  /** The fee ignoring free shipping. */
  baseFeeCents: number
  isFree: boolean
  deliveryDays: string
}

export interface UnknownShippingQuote extends QuoteBase {
  known: false
  metroManilaCents: number
  provincialMinCents: number
  provincialMaxCents: number
  /** Lowest/highest fee anywhere in PH — "₱60–100, set at checkout". */
  minFeeCents: number
  maxFeeCents: number
  /** Subtotal already over the threshold: free wherever they are. */
  isFree: boolean
}

export type ShippingQuote = KnownShippingQuote | UnknownShippingQuote

export function getShippingQuote({
  region,
  subtotalCents,
  excludeFreeShipping = false,
}: ShippingQuoteInput): ShippingQuote {
  const remaining = FREE_SHIPPING_THRESHOLD_CENTS - subtotalCents
  const base: QuoteBase = {
    freeShippingThresholdCents: FREE_SHIPPING_THRESHOLD_CENTS,
    remainingForFreeCents:
      excludeFreeShipping || remaining <= 0 ? null : remaining,
    codSurchargeCents: 0,
  }

  if (region) {
    const province = region.province?.trim() || ''
    const feeCents = phShippingCostCentsForZone(
      region.zone,
      province,
      subtotalCents,
      excludeFreeShipping,
    )
    return {
      ...base,
      known: true,
      zone: region.zone,
      zoneLabel: SHIPPING_ZONE_LABELS[region.zone],
      province: province || null,
      feeCents,
      baseFeeCents: phBaseRateCents(region.zone, province),
      isFree: feeCents === 0,
      deliveryDays: SHIPPING_ZONE_DELIVERY_DAYS[region.zone],
    }
  }

  const provincial = phProvincialRateRangeCents()
  const metro = SHIPPING_ZONE_RATE_CENTS.metro_manila
  const all = SHIPPING_ZONES.map((z) => SHIPPING_ZONE_RATE_CENTS[z])
  return {
    ...base,
    known: false,
    metroManilaCents: metro,
    provincialMinCents: provincial.min,
    provincialMaxCents: provincial.max,
    minFeeCents: Math.min(metro, ...all),
    maxFeeCents: Math.max(provincial.max, ...all),
    isFree: !excludeFreeShipping && remaining <= 0,
  }
}

/** Checkout's address → the QuoteRegion used for the estimate cookie. */
export function quoteRegionFromAddress(
  region: string,
  province: string,
): QuoteRegion | null {
  if (!region) return null
  return {
    zone: shippingZoneForRegion(region),
    province: province.trim() || undefined,
  }
}

// ---------------------------------------------------------------------------
// Saved region cookie — zone (+ province when it came from a real checkout
// address). No personal data: a province name is shared by millions.
// ---------------------------------------------------------------------------

export const SHIPPING_REGION_COOKIE = 'spades_ship_region'
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 180

export function serializeQuoteRegion(region: QuoteRegion): string {
  return region.province
    ? `${region.zone}|${encodeURIComponent(region.province)}`
    : region.zone
}

export function parseQuoteRegion(
  raw: string | null | undefined,
): QuoteRegion | null {
  if (!raw) return null
  const [zone, province] = raw.split('|')
  if (!(SHIPPING_ZONES as readonly string[]).includes(zone)) return null
  let decoded: string | undefined
  try {
    decoded = province ? decodeURIComponent(province).slice(0, 60) : undefined
  } catch {
    decoded = undefined
  }
  return { zone: zone as ShippingZone, province: decoded || undefined }
}

export function readSavedQuoteRegion(): QuoteRegion | null {
  if (typeof document === 'undefined') return null
  const match = document.cookie
    .split('; ')
    .find((c) => c.startsWith(`${SHIPPING_REGION_COOKIE}=`))
  return parseQuoteRegion(match?.slice(SHIPPING_REGION_COOKIE.length + 1))
}

export function saveQuoteRegion(region: QuoteRegion): void {
  if (typeof document === 'undefined') return
  document.cookie = `${SHIPPING_REGION_COOKIE}=${serializeQuoteRegion(region)}; path=/; max-age=${COOKIE_MAX_AGE_SECONDS}; samesite=lax`
  window.dispatchEvent(new Event(SHIPPING_REGION_CHANGE_EVENT))
}

/** Fired on window whenever the saved region changes, so every estimate on
 *  the page (buy box, popup, cart) updates together. */
export const SHIPPING_REGION_CHANGE_EVENT = 'spades:shipping-region-change'
