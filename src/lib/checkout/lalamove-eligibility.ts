/**
 * Whether the Lalamove same-day-courier checkout option should be offered:
 * Spades only, Metro Manila only, and never Sunday or Saturday from 3PM
 * onwards (no staff around to book/confirm a rider that late into the
 * weekend). Checked both client-side (to show/hide the option) and
 * server-side in place-order.ts (never trust the client).
 *
 * Orders can be PLACED any time within that window, but actual riders are
 * only booked 10AM-3PM daily — see LALAMOVE_BOOKING_START_HOUR/END_HOUR
 * below, used for the customer-facing copy explaining when their order will
 * actually get booked, not for gating whether the option is selectable.
 */
import { shippingZoneForRegion } from '#/lib/checkout/shipping'
import { storeLocalDayOfWeek, storeLocalHour } from '#/lib/utils/date-range'

/** Master switch for the Lalamove checkout option. Off = the option is
 *  hidden at checkout and place-order.ts rejects any Lalamove order. Flip
 *  back to true to re-enable. */
export const LALAMOVE_ENABLED = false

const SUNDAY = 0
const SATURDAY = 6
const SATURDAY_CUTOFF_HOUR = 15

/** The daily window staff actually book Lalamove riders in — informational
 *  only (see module doc comment above), shown in the checkout copy so
 *  customers know when to expect their order booked. */
export const LALAMOVE_BOOKING_START_HOUR = 10
export const LALAMOVE_BOOKING_END_HOUR = 15

/** Temporary pause (holiday break): until this moment (Manila time) the
 *  option shows at checkout disabled with LALAMOVE_PAUSE_REASON, and
 *  place-order.ts rejects Lalamove orders. Resumes on its own after it. */
const LALAMOVE_PAUSED_UNTIL_MS = Date.parse('2026-12-26T00:00:00+08:00')
export const LALAMOVE_PAUSE_REASON =
  'Lalamove is paused for the holidays and resumes on Dec 26.'

export function isLalamovePaused(now: Date = new Date()): boolean {
  return now.getTime() < LALAMOVE_PAUSED_UNTIL_MS
}

/** Customer-facing reason the option is disabled right now. */
export function lalamoveUnavailableReason(now: Date = new Date()): string {
  return isLalamovePaused(now)
    ? LALAMOVE_PAUSE_REASON
    : 'Not available Saturday from 3PM onwards, or on Sundays.'
}

export function isLalamoveAvailableToday(now: Date = new Date()): boolean {
  if (isLalamovePaused(now)) return false
  const day = storeLocalDayOfWeek(now)
  if (day === SUNDAY) return false
  if (day === SATURDAY && storeLocalHour(now) >= SATURDAY_CUTOFF_HOUR) {
    return false
  }
  return true
}

/** Brand/region check only, no day-of-week — lets the checkout UI show the
 *  Lalamove option (disabled, with a "not available on Sundays" note) on a
 *  Sunday instead of hiding it outright, so a Metro Manila customer
 *  browsing on a Sunday still knows the option exists. */
export function isLalamoveRegionEligible(input: {
  brand: string
  region: string
}): boolean {
  return (
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- intentional on/off switch
    LALAMOVE_ENABLED &&
    input.brand === 'spades' &&
    shippingZoneForRegion(input.region) === 'metro_manila'
  )
}

export function isLalamoveEligible(input: {
  brand: string
  region: string
  now?: Date
}): boolean {
  return isLalamoveRegionEligible(input) && isLalamoveAvailableToday(input.now)
}

// Charged to the customer on top of the live quote (see place-order.ts) —
// the trip gets re-quoted when staff actually book it later, which can run
// higher during rush hour, so this buffer is the store's cushion against
// that drift rather than something collected from the customer again.
export const LALAMOVE_FEE_BUFFER_CENTS = 5000
