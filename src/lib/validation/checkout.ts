import { z } from 'zod'
import { SUPPORTED_CURRENCIES } from '#/lib/utils/money'
import { PH_MOBILE_ERROR_MESSAGE, normalizePhMobile } from '#/lib/utils/phone'

/**
 * Checkout's own address schema — deliberately separate from
 * lib/validation/address.ts's philippineAddressSchema (used by the account
 * address book, which stays PH-only). Checkout ships anywhere: a 'PH'
 * destination uses the existing region/province/city/barangay cascading
 * fields and a PH mobile number; any other country uses general
 * city/province/postal-code fields and a more permissive phone format —
 * enforced below via superRefine since which fields are required depends
 * on `country`.
 */
export const checkoutContactBaseSchema = z.object({
  email: z.string().trim().email(),
  recipientName: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(1).max(30),
  country: z.string().trim().length(2).default('PH'),
  region: z.string().trim().max(120).optional(),
  province: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1).max(120),
  barangay: z.string().trim().max(120).optional(),
  // Optional for PH (couriers route by barangay/city, and 39 shoppers hit a
  // validation error on it in Nov 2026); required for international
  // addresses — enforced in the superRefine below.
  postalCode: z.string().trim().max(12).default(''),
  addressLine1: z.string().trim().min(1).max(200),
  addressLine2: z.string().trim().max(200).optional(),
  landmark: z.string().trim().max(200).optional(),
  orderNotes: z.string().trim().max(500).optional(),
  // 'lalamove' only ever applies to Spades/Metro-Manila, any day except
  // Sunday (see lib/checkout/lalamove-eligibility.ts).
  shippingMethod: z.enum(['standard', 'lalamove']).default('standard'),
  // Nullable, not just optional — CheckoutInfo (see
  // lib/checkout/CheckoutContext.tsx) uses null for "no pin yet".
  lalamoveDropoffLat: z.number().nullable().optional(),
  lalamoveDropoffLng: z.number().nullable().optional(),
  lalamoveDropoffAddress: z.string().trim().max(300).optional(),
})

export const checkoutContactSchema = checkoutContactBaseSchema
  .superRefine((data, ctx) => {
    if (data.country !== 'PH') {
      if (!data.postalCode) {
        ctx.addIssue({
          code: 'custom',
          path: ['postalCode'],
          message: 'Postal code is required',
        })
      }
      return
    }
    if (normalizePhMobile(data.phone) === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['phone'],
        message: PH_MOBILE_ERROR_MESSAGE,
      })
    }
    if (!data.region) {
      ctx.addIssue({
        code: 'custom',
        path: ['region'],
        message: 'Region is required',
      })
    }
    if (!data.barangay) {
      ctx.addIssue({
        code: 'custom',
        path: ['barangay'],
        message: 'Barangay is required',
      })
    }
    if (
      data.shippingMethod === 'lalamove' &&
      (data.lalamoveDropoffLat == null ||
        data.lalamoveDropoffLng == null ||
        !data.lalamoveDropoffAddress)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['lalamoveDropoffLat'],
        message: 'Drop a pin for your Lalamove delivery location',
      })
    }
  })
  // Store every PH number in one format (09XXXXXXXXX) however it was typed —
  // validated above, so normalizePhMobile can't return null here.
  .transform((data) =>
    data.country === 'PH'
      ? { ...data, phone: normalizePhMobile(data.phone) ?? data.phone }
      : data,
  )

export type CheckoutContactInput = z.infer<typeof checkoutContactBaseSchema>

/**
 * 'cod' places the order directly. 'online' also places the order (stock is
 * reserved immediately either way) but returns a Xendit invoice URL to
 * redirect the customer to instead of a confirmation page — see
 * src/server/checkout/place-order.ts.
 *
 * currency is the customer's selected display currency (see
 * lib/currency/CurrencyContext.tsx) — place-order.ts only honors it for the
 * 'online' path (COD always charges PHP) and re-derives the actual charge
 * amount server-side from the exchange_rates table, never trusting a
 * client-computed amount.
 */
export const placeOrderSchema = z.object({
  contact: checkoutContactSchema,
  // With a gift card, this is how the remainder is paid (ignored when the
  // card covers the whole order).
  paymentProvider: z.enum(['cod', 'online']),
  giftCardCode: z.string().trim().max(40).nullable().optional(),
  currency: z.enum(SUPPORTED_CURRENCIES).default('PHP'),
  // First-click Facebook ad attribution — see lib/analytics/fbclid.ts.
  // Null/absent just means this order isn't attributable to a Facebook ad,
  // not a validation failure.
  fbclid: z.string().trim().min(1).max(500).nullable().optional(),
})

export type PlaceOrderInput = z.infer<typeof placeOrderSchema>
