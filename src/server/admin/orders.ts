import { chargedItemAmounts } from '#/lib/creators/money'
import { createServerFn } from '@tanstack/react-start'
import { waitUntil } from '@vercel/functions'
import { z } from 'zod'
import {
  bulkCancelOrdersSchema,
  cancelOrderSchema,
  orderStatusUpdateSchema,
  shipmentUpdateSchema,
  updateOrderItemsSchema,
} from '#/lib/validation/admin/orders'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { getErrorMessage } from '#/lib/utils/errors'
import { majorUnitsToCents } from '#/lib/utils/money'
import { getXenditPaymentStatus } from '#/lib/xendit/client'
import { mintOrderFromReservation } from '#/server/checkout/mint-order'
import {
  previousPeriod,
  storeLocalDateKey,
  storeRangeToUtcBounds,
} from '#/lib/utils/date-range'
import { pushFulfillmentUpdate } from '#/server/integrations/marketplaces/sync-engine'
import { chunkArray, fetchAllRows } from '#/lib/utils/paginate'
import {
  inboundReplyToAddress,
  sendEmail,
  withDisplayName,
} from '#/lib/email/resend'
import {
  shipmentTrackingEmailHtml,
  shipmentTrackingEmailSubject,
} from '#/lib/email/templates/shipment-tracking'
import {
  pickupPhotoEmailHtml,
  pickupPhotoEmailSubject,
} from '#/lib/email/templates/pickup-photo'
import {
  failedDeliveryEmailHtml,
  failedDeliveryEmailSubject,
} from '#/lib/email/templates/failed-delivery'
import {
  outOfStockCancelledEmailHtml,
  outOfStockCancelledEmailSubject,
} from '#/lib/email/templates/out-of-stock-cancelled'
import {
  orderUpdatedEmailHtml,
  orderUpdatedEmailSubject,
} from '#/lib/email/templates/order-updated'
import { primaryHostnameFor } from '#/server/storefront/domain'
import type { Brand } from '#/server/storefront/domain'
import type { OrderShippingAddress } from '#/lib/checkout/shipping-address'
import { isOrderItemsEditable } from '#/lib/admin/order-editability'
import { resolveDiscountForCart } from '#/server/cart/discount'
import {
  LUZON_REGIONS,
  NCR_REGION,
  VISAYAS_REGIONS,
  shippingCostCents,
} from '#/lib/checkout/shipping'
import { applyMarketMarkup } from '#/lib/checkout/market-pricing'
import {
  getLalamoveOrderStatus,
  getLalamoveQuotation,
  placeLalamoveOrder,
} from '#/lib/lalamove/client'
import type { ExchangeRates } from '#/lib/utils/money'
import type { MarketShippingConfig } from '#/server/storefront/market-pricing'
import type { LalamoveInfo } from '#/types/database.types'
import { logStaffActivity } from './activity-log'
import {
  applyMissingItemCounts,
  loadMissingQuantities,
  loadOrderMissingItems,
} from './missing-items'
import type { OrderMissingItemWithStaff } from './missing-items'
import { restockableQuantity } from '#/lib/admin/missing-items'
import type {
  CartItemWithVariant,
  Customer,
  Order,
  OrderItem,
  OrderSource,
  OrderStatus,
  PackingPhotoMessage,
  Payment,
  ReturnStatus,
  Shipment,
  ShipmentStatus,
} from '#/types/entities'

const MANAGE_ROLES = ['super_admin', 'admin', 'manager', 'packer'] as const

// 'packed' deliberately excluded — a tracking label/courier assignment can
// exist before the courier actually collects the parcel, and that's not
// "fulfilled" yet (matches the same distinction the seller's Shopify-side
// sync app makes; see sync-engine.ts's syncFulfillmentInfo).
const FULFILLED_SHIPMENT_STATUSES = new Set([
  'in_transit',
  'out_for_delivery',
  'delivered',
])

/** Explicit allow-list so status can't be free-form updated — see src/server/orders/README.md. */
const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ['paid', 'cancelled', 'failed'],
  paid: ['processing', 'refunded', 'cancelled'],
  processing: ['packed', 'cancelled'],
  packed: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
  failed: [],
}

export interface OrderWithCustomer extends Order {
  customer: Pick<Customer, 'id' | 'email' | 'full_name'>
  order_items: (Pick<
    OrderItem,
    | 'id'
    | 'product_name_snapshot'
    | 'variant_label_snapshot'
    | 'quantity'
    | 'variant_id'
  > & { image_url: string | null })[]
  payments: Pick<Payment, 'status' | 'created_at'>[]
  shipments: Pick<Shipment, 'status' | 'carrier' | 'tracking_number'>[]
}
export interface OrderReturn {
  id: string
  reason: string
  status: ReturnStatus
  quantity: number
  refund_amount_cents: number | null
  requested_at: string
  resolved_at: string | null
}

export interface OrderWithDetails extends Order {
  customer: Customer
  order_items: (OrderItem & {
    image_url: string | null
    /** Which product this variant belongs to — needed by the order-items
     *  editor's variant-swap dropdown (src/components/admin/
     *  OrderItemsEditor.tsx) to look up sibling variants/sizes. Null when
     *  the variant itself has since been deleted from the catalog
     *  (order_items.variant_id is ON DELETE SET NULL). */
    product_id: string | null
    /** The variant's *current* catalog price (product_variants.price_cents)
     *  — not a snapshot of what it was when this order was placed. Used by
     *  the order-detail page as the "original retail price" (ORP) a
     *  marketplace order's markup is computed from — see
     *  marketplacePriceMarkupPercent's doc comment below for why this is
     *  deliberately the live price rather than a reverse-engineered one.
     *  Null when the variant has since been deleted from the catalog. */
    current_price_cents: number | null
  })[]
  payments: Payment[]
  shipments: Shipment[]
  returns: OrderReturn[]
  /** Units missing from the returned parcel, per line (0158). */
  missing_items: OrderMissingItemWithStaff[]
  /** Packing photo sent to the TikTok buyer (0163); null = never tried. */
  packing_photo: Pick<
    PackingPhotoMessage,
    'status' | 'error' | 'sent_at' | 'attempted_at'
  > | null
  /** Null when no discount was applied, or the discount itself was since
   *  deleted (orders.discount_id is ON DELETE SET NULL) — lets staff see
   *  which promo (Clearance Sale, Birthday, an abandoned-cart code, etc.)
   *  actually produced order.discount_cents. */
  discount: { title: string; code: string | null } | null
  /** Computed live from the customer's real order history, not the
   *  customers table's own counter columns — nothing currently keeps those
   *  maintained (see the same note in listCustomers below). */
  customerStats: { ordersCount: number; failedDeliveryCount: number }
  /** The marketplace connection's *current* price_markup_percent, when this
   *  order's source is a synced marketplace (shopee/tiktok_shop) — lets the
   *  order-detail page show each item's original retail price (ORP) and
   *  what the markup computes to on top of it. Null for storefront/admin
   *  orders, or if the connection's markup has since been removed.
   *
   *  Deliberately paired with each item's *current* product_variants.price_cents
   *  (order_items.current_price_cents) rather than reverse-engineering an
   *  "implied ORP" from unit_price_cents (the actual charged price) — the
   *  charged price can reflect an active storefront sale layered on top of
   *  the markup (see sync-engine.ts's pushPriceForAllProducts), and
   *  dividing that back out by markup alone silently ignores the sale,
   *  producing a number that doesn't match the real catalog price at all.
   *  Confirmed live: a same-day Shopee order (SPD-10889, 15% markup) shows
   *  unit_price_cents ₱779 while the variant's real base price is ₱797 —
   *  reversing 779/1.15 gives a wrong "ORP" of ₱677, when a 15% storefront
   *  sale active that same day (797 × 1.15 × 0.85 ≈ 779) fully explains the
   *  gap instead. Showing the real current base price + forward markup may
   *  therefore not equal what a marketplace buyer was actually charged
   *  whenever a sale was active or the price has since changed — that's
   *  expected and visible by comparing against unit_price_cents above it,
   *  not a bug in this number. */
  marketplacePriceMarkupPercent: number | null
}

interface VariantProductInfo {
  imageUrl: string | null
  productId: string
  /** The variant's *current* catalog price — not a snapshot of what it was
   *  when this order was placed (order_items only snapshots unit_price_cents,
   *  the actual charged price). Used by the order-detail page to show a
   *  marketplace order's "original retail price" alongside its markup —
   *  see OrderWithDetails.marketplacePriceMarkupPercent's doc comment for
   *  why this can't be reconstructed from the charged price alone (an
   *  active sale at charge time makes that reverse math wrong). */
  priceCents: number
}

/**
 * order_items only stores product/variant name snapshots, not an image or
 * product id — this looks both up via product_variants (which, unlike
 * orders/order_items, has a real Relationships entry in database.types.ts,
 * so the embedded select type-checks cleanly).
 */
async function getVariantProductInfo(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  variantIds: string[],
): Promise<Map<string, VariantProductInfo>> {
  const map = new Map<string, VariantProductInfo>()
  if (variantIds.length === 0) return map

  const { data, error } = await admin
    .from('product_variants')
    .select('id, product_id, price_cents, product:products(images)')
    .in('id', variantIds)
  if (error) throw error

  for (const row of data) {
    map.set(row.id, {
      imageUrl: row.product.images[0] ?? null,
      productId: row.product_id,
      priceCents: row.price_cents,
    })
  }
  return map
}

const listOrdersFilterSchema = z.object({
  status: z.string().optional(),
  source: z.string().optional(),
  brand: z.string().optional(),
  fulfillment: z
    .enum([
      'unfulfilled',
      'fulfilled',
      'pending',
      'packed',
      'in_transit',
      'delivered',
    ])
    .optional(),
  zone: z
    .enum(['metro_manila', 'luzon', 'visayas', 'mindanao', 'international'])
    .optional(),
  /** Filters against orders.has_pre_order_items — a plain boolean column,
   *  so unlike zone/fulfillment above this needs no id-resolution step. */
  preOrder: z.enum(['yes', 'no']).optional(),
  q: z.string().optional(),
  /** The Orders page's "Notice" button — Online Store orders placed more
   *  than STALE_UNFULFILLED_DAYS ago with no shipment created at all yet.
   *  Cancelled orders are left out: nobody needs to ship them.
   *  Marketplace orders (TikTok Shop, Shopee, Lazada) are deliberately
   *  excluded: their fulfillment SLA is the marketplace's own, outside our
   *  control, so flagging those here would just be noise. */
  staleUnfulfilled: z.boolean().optional(),
  /** The Orders page's "TikTok Notice" button — TikTok Shop orders placed
   *  more than STALE_TIKTOK_AWAITING_SHIPMENT_HOURS ago still sitting in
   *  TikTok's AWAITING_SHIPMENT status (our 'pending' shipment status,
   *  shown elsewhere as "Awaiting Shipment" — TikTok Seller Center's own
   *  "awaiting arrangement," i.e. staff still needs to arrange/print the
   *  shipping label). Cancelled orders are left out (their shipment row
   *  stays 'pending' forever). Unlike staleUnfulfilled above, this one exists
   *  specifically because staff can forget a TikTok order sits outside the
   *  Online Store fulfillment workflow they check by habit. */
  staleTiktokAwaitingShipment: z.boolean().optional(),
  /** First-click Facebook ad attribution (see lib/analytics/fbclid.ts) —
   *  'yes' is the only value (no 'no' counterpart) since "show me
   *  everything NOT from a Facebook ad" isn't a filter anyone's asked for,
   *  same reasoning as preOrder's sibling filters that only have one
   *  meaningful direction. */
  fbclid: z.enum(['yes']).optional(),
  /** The Orders page's "Hide cancelled" button — combines with every other
   *  filter. */
  hideCancelled: z.boolean().optional(),
})

const STALE_UNFULFILLED_DAYS = 7
const STALE_TIKTOK_AWAITING_SHIPMENT_HOURS = 36

type ZoneFilter = NonNullable<z.infer<typeof listOrdersFilterSchema>['zone']>

/** PostgREST filter value list: each item double-quoted (region names
 *  contain parentheses and spaces). */
function quotedList(values: Iterable<string>): string {
  return `(${Array.from(values, (v) => `"${v.replace(/"/g, '\\"')}"`).join(',')})`
}

const ADDRESS_COUNTRY = 'shipping_address->>country'
const ADDRESS_REGION = 'shipping_address->>region'

/**
 * Narrows an orders query to one delivery zone, matching the admin Orders
 * table's own "Delivery method" column (shippingZoneForRegion, plus the
 * same country-based "International" check): a country other than PH is
 * International, otherwise the region decides, with any unknown/missing
 * region counting as Mindanao (shippingZoneForRegion's fallback).
 *
 * Filters on the shipping_address jsonb in the query itself. This used to
 * read every order's address and pass the matching ids as `.in('id', ids)`
 * — thousands of ids per zone, far past PostgREST's request-URL limit, so
 * the zone filter crashed the Orders page.
 */
function applyZoneFilter<
  TQuery extends {
    eq: (column: string, value: string) => TQuery
    in: (column: string, values: readonly string[]) => TQuery
    not: (column: string, operator: string, value: unknown) => TQuery
    or: (filters: string) => TQuery
  },
>(q: TQuery, zone: ZoneFilter | undefined): TQuery {
  if (!zone) return q
  q = q.not('shipping_address', 'is', null)
  if (zone === 'international') {
    return q
      .not(ADDRESS_COUNTRY, 'is', null)
      .not(ADDRESS_COUNTRY, 'in', '("",PH)')
  }
  q = q.or(`${ADDRESS_COUNTRY}.is.null,${ADDRESS_COUNTRY}.in.("",PH)`)
  if (zone === 'metro_manila') return q.eq(ADDRESS_REGION, NCR_REGION)
  if (zone === 'luzon') return q.in(ADDRESS_REGION, [...LUZON_REGIONS])
  if (zone === 'visayas') return q.in(ADDRESS_REGION, [...VISAYAS_REGIONS])
  // Mindanao: anything that isn't NCR / Luzon / Visayas, including no
  // region at all.
  return q.or(
    `${ADDRESS_REGION}.is.null,${ADDRESS_REGION}.not.in.${quotedList([
      NCR_REGION,
      ...LUZON_REGIONS,
      ...VISAYAS_REGIONS,
    ])}`,
  )
}

type ShipmentFilterStatus = Exclude<
  NonNullable<z.infer<typeof listOrdersFilterSchema>['fulfillment']>,
  'unfulfilled' | 'fulfilled'
>

/**
 * Resolves the fulfillment filter, shared by both `listOrders` and
 * `getOrdersCount` so they filter identically. Returns `{ hasShipment }`
 * for "unfulfilled"/"fulfilled" (a plain boolean equality check against
 * orders.has_shipment), `{ shipmentStatus }` for a specific shipment status
 * (applied by inner-joining shipments in the query itself), or `{}` when
 * no filter is set.
 */
function resolveFulfillmentFilter(
  fulfillment: z.infer<typeof listOrdersFilterSchema>['fulfillment'],
): { hasShipment?: boolean; shipmentStatus?: ShipmentFilterStatus } {
  // 'fulfilled'/'unfulfilled' answer via orders.has_shipment (a plain
  // boolean column) instead of fetching every shipment's order_id — this
  // store has 3,000+ shipments, and passing that many ids as a REST
  // .in()/.not(in) filter blew past Supabase's request-URL length limit
  // ("414 Request-URI Too Large"). See 0048_orders_has_shipment.sql.
  if (fulfillment === 'unfulfilled' || fulfillment === 'fulfilled') {
    return { hasShipment: fulfillment === 'fulfilled' }
  }
  // A specific shipment status used to pre-fetch every matching
  // shipment's order_id and pass them as `.in('id', ids)` — fine at a few
  // hundred, but with 11,000+ in-transit shipments that request URL was far
  // past PostgREST's limit and the Orders page crashed with a bare error.
  // The callers inner-join shipments and filter on shipments.status
  // instead, so no id list is ever sent.
  if (fulfillment) return { shipmentStatus: fulfillment }
  return {}
}

/** Bare `YYYY-MM-DD` only — `new Date(search)` alone is far too permissive
 *  (it happily parses a bare 4-digit string like "5320" as the year
 *  5320-01-01), which turned a plain order-number digit search into a
 *  spurious placed_at range that mostly matched nothing but still diluted
 *  the result set. */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// A search term that matches many order_items/customers (e.g. a common
// product name like "denim") used to blow this straight into a single
// PostgREST `.or('id.in.(...)')` filter with hundreds of ids — a request
// URL well past Supabase's length limit, failing with a bare "Bad Request"
// on any popular search term. Same class of bug already hit and fixed once
// for the fulfillment filter below (see resolveFulfillmentOrderIds' own
// comment) — same fix here: chunk any id list before it ever reaches a
// `.in()`/`.or()` filter.
const SEARCH_ID_CHUNK_SIZE = 200

/** Parses a plain peso amount ("2017.8", "947", "947.00") into integer
 *  cents for an exact total_cents match — string-based (never
 *  `Number(value) * 100`) so e.g. "2017.8" can't land on 201779 from a
 *  float rounding error. Returns null for anything that isn't just digits
 *  and an optional 1-2 digit decimal (a product name, SKU, order number,
 *  etc. never matches this and falls through to the other search paths). */
function parsePesosToCentsForSearch(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value)
  if (!match) return null
  const [, wholePesos, decimalPart = ''] = match
  return Number(wholePesos) * 100 + Number(decimalPart.padEnd(2, '0'))
}

/** Every order id matching any part of the free-text search — product
 *  name/SKU, tracking number, customer name/email, order number, a
 *  marketplace's own order id, an order total in pesos, or (for a bare
 *  YYYY-MM-DD) that day's orders. Shared by `listOrders` and
 *  `getOrdersCount`, both of which apply their own status/source/brand/
 *  fulfillment filters on top of this id set rather than folding
 *  everything into one filter string. */
async function resolveSearchMatchedOrderIds(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  search: string,
): Promise<string[]> {
  // Staff type names loosely — reordered, missing a middle name, etc. — so
  // "Juan Cruz" should still find "Juan Dela Cruz". Splitting on whitespace
  // and requiring every token to appear somewhere (not necessarily
  // contiguous, unlike a single ilike) covers that; email stays a plain
  // substring match since it's typed as one unbroken token anyway.
  const nameTokens = search.split(/\s+/).filter(Boolean)
  const nameCondition =
    nameTokens.length > 1
      ? `and(${nameTokens.map((t) => `full_name.ilike.%${t}%`).join(',')})`
      : `full_name.ilike.%${search}%`

  // order_number/external_order_id/date matches are resolved as their own
  // id-fetching query — a plain ilike/range condition, never an id list,
  // so this one is never at risk of the URL-length problem.
  const directOrConditions = [`order_number.ilike.%${search}%`]
  // external_order_id is a raw UUID for every storefront order (the
  // checkout_reservations id — never shown to anyone, never worth
  // searching), so an ilike substring match against it was matching
  // unrelated orders purely by hex-digit coincidence (e.g. searching a
  // plain order-number digit string like "5320" turns up hits inside
  // random UUIDs), burying the real order-number match under noise.
  // Marketplace orders' external_order_id is the platform's real,
  // human-meaningful order id, so it stays searchable there — gated to
  // longer queries since a short digit run (e.g. "5320") still turns up
  // coincidental hits inside marketplaces' 15+ digit numeric order ids.
  if (search.length >= 6) {
    directOrConditions.push(
      `and(source.neq.storefront,external_order_id.ilike.%${search}%)`,
    )
  }
  if (ISO_DATE_RE.test(search)) {
    // Store-local day boundaries, not the host's local time — matches the
    // same PH (UTC+8) treatment used everywhere else `placed_at` gets
    // compared against a calendar date.
    const { start, end } = storeRangeToUtcBounds(search, search)
    directOrConditions.push(`and(placed_at.gte.${start},placed_at.lte.${end})`)
  }
  const searchCents = parsePesosToCentsForSearch(search)
  if (searchCents !== null) {
    directOrConditions.push(`total_cents.eq.${searchCents}`)
  }

  const [
    { data: directMatches },
    { data: matchingCustomers },
    { data: matchingItems },
    { data: matchingShipments },
  ] = await Promise.all([
    admin.from('orders').select('id').or(directOrConditions.join(',')),
    admin
      .from('customers')
      .select('id')
      .or(`email.ilike.%${search}%,${nameCondition}`),
    admin
      .from('order_items')
      .select('order_id')
      .or(
        `product_name_snapshot.ilike.%${search}%,sku_snapshot.ilike.%${search}%`,
      ),
    admin
      .from('shipments')
      .select('order_id')
      .ilike('tracking_number', `%${search}%`),
  ])
  const orderIdsFromDirect = (directMatches ?? []).map((o) => o.id)
  const customerIds = (matchingCustomers ?? []).map((c) => c.id)
  const orderIdsFromItems = (matchingItems ?? []).map((i) => i.order_id)
  const orderIdsFromShipments = (matchingShipments ?? []).map((s) => s.order_id)

  // A matching customer's orders are looked up chunked — a common name
  // (or, worse, a one-letter/short email fragment) can match hundreds of
  // customers, and every one of those ids feeding straight into `.in()`
  // is exactly the same failure mode this function exists to avoid.
  const orderIdsFromCustomers: string[] = []
  if (customerIds.length > 0) {
    const chunkResults = await Promise.all(
      chunkArray(customerIds, SEARCH_ID_CHUNK_SIZE).map((chunk) =>
        admin.from('orders').select('id').in('customer_id', chunk),
      ),
    )
    for (const { data } of chunkResults) {
      orderIdsFromCustomers.push(...(data ?? []).map((o) => o.id))
    }
  }

  return Array.from(
    new Set([
      ...orderIdsFromDirect,
      ...orderIdsFromCustomers,
      ...orderIdsFromItems,
      ...orderIdsFromShipments,
    ]),
  )
}

/** Payment filter value (alongside the order statuses) for orders paid
 *  fully or partly with a gift card. */
export const GIFT_CARD_PAYMENT_FILTER = 'gift_card'

export const listOrders = createServerFn({ method: 'GET' })
  .validator(
    listOrdersFilterSchema.extend({
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(1).max(100).default(25),
    }),
  )
  .handler(async ({ data }): Promise<OrderWithCustomer[]> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const { hasShipment, shipmentStatus } = resolveFulfillmentFilter(
      data.fulfillment,
    )

    const search = data.q?.trim()
    const matchedOrderIds = search
      ? await resolveSearchMatchedOrderIds(admin, search)
      : null
    if (matchedOrderIds && matchedOrderIds.length === 0) return []

    // staleTiktokAwaitingShipment's own candidate set runs into the
    // hundreds (unlike staleUnfulfilled's has_shipment boolean column,
    // there's no equivalent plain column for "has a pending shipment"), far
    // past what an `.in('id', ids)` filter can safely carry in one request
    // URL (same class of crash fixed once already on the Restock page) —
    // so instead of pre-resolving ids, this inner-joins shipments and
    // filters the join itself, same technique already used by
    // getUnreadFailedDeliveryReplyCount (order-emails.ts). The join only
    // switches to !inner when this filter is active — doing it
    // unconditionally would silently drop every shipment-less order from
    // the default, unfiltered Orders view.
    // The fulfillment shipment-status filter uses the same inner join.
    const shipmentsEmbed =
      data.staleTiktokAwaitingShipment || shipmentStatus
        ? 'shipments!inner(status, carrier, tracking_number)'
        : 'shipments(status, carrier, tracking_number)'
    const giftCardEmbed =
      data.status === GIFT_CARD_PAYMENT_FILTER
        ? ', gift_card_payment:payments!inner(provider)'
        : ''

    // A fresh builder per call — `.in('id', chunk)` needs its own base query
    // for each chunk below, rather than accumulating onto one shared
    // reference (which would just AND every chunk's ids together instead of
    // querying each chunk independently).
    function buildQuery(idChunk?: string[]) {
      let q = admin
        .from('orders')
        .select(
          `*, customer:customers(id, email, full_name), order_items(id, product_name_snapshot, variant_label_snapshot, quantity, variant_id), payments(status, created_at), ${shipmentsEmbed}${giftCardEmbed}`,
        )
        .order('placed_at', { ascending: false })

      if (data.status === GIFT_CARD_PAYMENT_FILTER) {
        // Any order paid fully or partly with a gift card (a 'gift_card'
        // payment row), whatever its status. Inner-joined under its own
        // alias so the regular payments embed above stays complete.
        q = q.eq('gift_card_payment.provider', 'gift_card')
      } else if (data.status) {
        q = q.eq('status', data.status)
      } else {
        // Cancelled orders stay in the unfiltered default view (the table
        // shows them crossed out) so staff see every order placed. Only
        // failed ones (abandoned/never-paid online checkouts) are left out;
        // they're still reachable via the Payment filter.
        q = q.neq('status', 'failed')
      }
      if (data.source) q = q.eq('source', data.source)
      if (data.brand) q = q.eq('brand', data.brand)
      if (hasShipment !== undefined) q = q.eq('has_shipment', hasShipment)
      if (data.preOrder) {
        q = q.eq('has_pre_order_items', data.preOrder === 'yes')
      }
      if (data.fbclid) q = q.not('fbclid', 'is', null)
      if (data.hideCancelled) q = q.neq('status', 'cancelled')
      if (data.staleUnfulfilled) {
        const cutoff = new Date(
          Date.now() - STALE_UNFULFILLED_DAYS * 24 * 60 * 60 * 1000,
        ).toISOString()
        q = q
          .eq('source', 'storefront')
          .neq('status', 'cancelled')
          .eq('has_shipment', false)
          .lte('placed_at', cutoff)
      }
      if (data.staleTiktokAwaitingShipment) {
        const cutoff = new Date(
          Date.now() - STALE_TIKTOK_AWAITING_SHIPMENT_HOURS * 60 * 60 * 1000,
        ).toISOString()
        q = q
          .eq('source', 'tiktok_shop')
          .neq('status', 'cancelled')
          .lte('placed_at', cutoff)
          .eq('shipments.status', 'pending')
      }
      if (shipmentStatus) q = q.eq('shipments.status', shipmentStatus)
      q = applyZoneFilter(q, data.zone)
      if (idChunk) q = q.in('id', idChunk)
      return q
    }

    // The hand-written Database type (types/database.types.ts) has no
    // Relationships metadata for orders/customers/order_items, so
    // postgrest-js can't infer this embedded select — cast to the shape it
    // actually returns, same as getLalamoveOrders below. image_url isn't
    // part of the raw row; it's attached per item in the final map below.
    type RawOrderRow = Omit<OrderWithCustomer, 'order_items'> & {
      order_items: Omit<OrderWithCustomer['order_items'][number], 'image_url'>[]
    }

    let orders: RawOrderRow[]
    if (matchedOrderIds) {
      // Matches can run into the hundreds for a common search term (a
      // popular product name, a short customer-name fragment) — chunked to
      // stay under PostgREST's request-URL length limit (see
      // resolveSearchMatchedOrderIds' own comment), so pagination happens
      // in memory afterward rather than via a single SQL-level .range().
      const chunkResults = await Promise.all(
        chunkArray(matchedOrderIds, SEARCH_ID_CHUNK_SIZE).map(async (chunk) => {
          const { data: rows, error } = await buildQuery(chunk)
          if (error) throw error
          return rows as unknown as RawOrderRow[]
        }),
      )
      const offset = (data.page - 1) * data.pageSize
      orders = chunkResults
        .flat()
        .sort(
          (a, b) =>
            new Date(b.placed_at).getTime() - new Date(a.placed_at).getTime(),
        )
        .slice(offset, offset + data.pageSize)
    } else {
      const offset = (data.page - 1) * data.pageSize
      const { data: rows, error } = await buildQuery().range(
        offset,
        offset + data.pageSize - 1,
      )
      if (error) throw error
      orders = rows as unknown as RawOrderRow[]
    }

    const variantIds = Array.from(
      new Set(
        orders.flatMap((o) =>
          o.order_items
            .map((i) => i.variant_id)
            .filter((v): v is string => !!v),
        ),
      ),
    )
    const variantInfoMap = await getVariantProductInfo(admin, variantIds)

    return orders.map((order) => ({
      ...order,
      order_items: order.order_items.map((item) => ({
        ...item,
        image_url: item.variant_id
          ? (variantInfoMap.get(item.variant_id)?.imageUrl ?? null)
          : null,
      })),
    }))
  })

// Kept as a separate, simple head-count query (no embedded joins) rather
// than folded into `listOrders`'s response — bundling a row array and a
// count into one return object broke TypeScript's inference for this
// handler (the embedded-relation row type is already at the edge of what it
// can resolve; wrapping it in another object tipped it over to `unknown`).
export const getOrdersCount = createServerFn({ method: 'GET' })
  .validator(listOrdersFilterSchema)
  .handler(async ({ data }): Promise<{ total: number }> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const { hasShipment, shipmentStatus } = resolveFulfillmentFilter(
      data.fulfillment,
    )

    const search = data.q?.trim()
    const matchedOrderIds = search
      ? await resolveSearchMatchedOrderIds(admin, search)
      : null
    if (matchedOrderIds && matchedOrderIds.length === 0) return { total: 0 }

    function buildQuery(idChunk?: string[]) {
      // Same inner-join-the-filter technique as listOrders' buildQuery
      // above (see its own comment) — the candidate set here runs into the
      // hundreds, too large for an `.in('id', ids)` filter to carry safely.
      const countSelect = [
        'id',
        data.staleTiktokAwaitingShipment || shipmentStatus
          ? 'shipments!inner(status)'
          : null,
        data.status === GIFT_CARD_PAYMENT_FILTER
          ? 'gift_card_payment:payments!inner(provider)'
          : null,
      ]
        .filter(Boolean)
        .join(', ')
      let q = admin
        .from('orders')
        .select(countSelect, { count: 'exact', head: true })

      if (data.status === GIFT_CARD_PAYMENT_FILTER) {
        q = q.eq('gift_card_payment.provider', 'gift_card')
      } else if (data.status) {
        q = q.eq('status', data.status)
      } else {
        q = q.neq('status', 'failed')
      }
      if (data.source) q = q.eq('source', data.source)
      if (data.brand) q = q.eq('brand', data.brand)
      if (hasShipment !== undefined) q = q.eq('has_shipment', hasShipment)
      if (data.preOrder) {
        q = q.eq('has_pre_order_items', data.preOrder === 'yes')
      }
      if (data.fbclid) q = q.not('fbclid', 'is', null)
      if (data.hideCancelled) q = q.neq('status', 'cancelled')
      if (data.staleUnfulfilled) {
        const cutoff = new Date(
          Date.now() - STALE_UNFULFILLED_DAYS * 24 * 60 * 60 * 1000,
        ).toISOString()
        q = q
          .eq('source', 'storefront')
          .neq('status', 'cancelled')
          .eq('has_shipment', false)
          .lte('placed_at', cutoff)
      }
      if (data.staleTiktokAwaitingShipment) {
        const cutoff = new Date(
          Date.now() - STALE_TIKTOK_AWAITING_SHIPMENT_HOURS * 60 * 60 * 1000,
        ).toISOString()
        q = q
          .eq('source', 'tiktok_shop')
          .neq('status', 'cancelled')
          .lte('placed_at', cutoff)
          .eq('shipments.status', 'pending')
      }
      if (shipmentStatus) q = q.eq('shipments.status', shipmentStatus)
      q = applyZoneFilter(q, data.zone)
      if (idChunk) q = q.in('id', idChunk)
      return q
    }

    if (matchedOrderIds) {
      // Same chunking rationale as listOrders above — each chunk's ids are
      // disjoint, so summing counts across chunks is exact, not an estimate.
      const counts = await Promise.all(
        chunkArray(matchedOrderIds, SEARCH_ID_CHUNK_SIZE).map(async (chunk) => {
          const { count, error } = await buildQuery(chunk)
          if (error) throw error
          return count ?? 0
        }),
      )
      return { total: counts.reduce((sum, c) => sum + c, 0) }
    }

    const { count, error } = await buildQuery()
    if (error) throw error
    return { total: count ?? 0 }
  })

export interface OrdersOverview {
  range: { from: string; to: string }
  orders: { count: number; previousCount: number; daily: number[] }
  itemsOrdered: { count: number; previousCount: number }
  returns: { count: number; previousCount: number }
  fulfilled: { count: number; previousCount: number }
  delivered: { count: number; previousCount: number }
  failedOrCancelled: { count: number; previousCount: number }
}

// Brief in-process cache so repeated loads of the same date range (e.g. every
// staff member landing on the default "Last 30 days" view) don't re-run the
// full row scan each time. This only helps within a single warm serverless
// instance — it's not a shared/global cache — but Vercel reuses warm
// instances for bursts of traffic, which is exactly when this matters most.
const OVERVIEW_CACHE_TTL_MS = 2 * 60_000
const overviewCache = new Map<
  string,
  { expiresAt: number; data: OrdersOverview }
>()

export const getOrdersOverview = createServerFn({ method: 'GET' })
  .validator(z.object({ from: z.string(), to: z.string() }))
  .handler(async ({ data }): Promise<OrdersOverview> => {
    await requireStaff()

    const cacheKey = `${data.from}|${data.to}`
    const cached = overviewCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) return cached.data

    const admin = getSupabaseAdminClient()

    const prev = previousPeriod(data.from, data.to)
    const { start: rangeStart, end: rangeEnd } = storeRangeToUtcBounds(
      data.from,
      data.to,
    )
    const { start: prevStart, end: prevEnd } = storeRangeToUtcBounds(
      prev.from,
      prev.to,
    )

    const [currentOrders, previousOrders, returnsCurrent, returnsPrevious] =
      await Promise.all([
        fetchAllRows((offset) =>
          admin
            .from('orders')
            .select(
              'id, status, placed_at, order_items(quantity), shipments(status, shipped_at)',
            )
            .gte('placed_at', rangeStart)
            .lte('placed_at', rangeEnd)
            .range(offset, offset + 999),
        ),
        fetchAllRows((offset) =>
          admin
            .from('orders')
            .select('id, status, order_items(quantity), shipments(status)')
            .gte('placed_at', prevStart)
            .lte('placed_at', prevEnd)
            .range(offset, offset + 999),
        ),
        admin
          .from('returns')
          .select('*', { count: 'exact', head: true })
          .gte('requested_at', rangeStart)
          .lte('requested_at', rangeEnd),
        admin
          .from('returns')
          .select('*', { count: 'exact', head: true })
          .gte('requested_at', prevStart)
          .lte('requested_at', prevEnd),
      ])

    if (returnsCurrent.error) throw returnsCurrent.error
    if (returnsPrevious.error) throw returnsPrevious.error

    const dailyMap = new Map<string, number>()
    for (
      const d = new Date(`${data.from}T00:00:00Z`);
      d <= new Date(`${data.to}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1)
    ) {
      dailyMap.set(d.toISOString().slice(0, 10), 0)
    }

    let itemsOrdered = 0
    let fulfilled = 0
    let delivered = 0
    let failedOrCancelled = 0

    for (const order of currentOrders) {
      const day = storeLocalDateKey(order.placed_at)
      if (dailyMap.has(day)) dailyMap.set(day, (dailyMap.get(day) ?? 0) + 1)

      itemsOrdered += order.order_items.reduce((sum, i) => sum + i.quantity, 0)

      const shipment = order.shipments.at(0)
      if (shipment && FULFILLED_SHIPMENT_STATUSES.has(shipment.status)) {
        fulfilled += 1
      }
      if (shipment?.status === 'delivered') delivered += 1
      if (order.status === 'cancelled' || order.status === 'failed') {
        failedOrCancelled += 1
      }
    }

    let previousItemsOrdered = 0
    let previousFulfilled = 0
    let previousFailedOrCancelled = 0
    for (const order of previousOrders) {
      previousItemsOrdered += order.order_items.reduce(
        (sum, i) => sum + i.quantity,
        0,
      )
      const shipment = order.shipments.at(0)
      if (shipment && FULFILLED_SHIPMENT_STATUSES.has(shipment.status)) {
        previousFulfilled += 1
      }
      if (order.status === 'cancelled' || order.status === 'failed') {
        previousFailedOrCancelled += 1
      }
    }
    const previousDelivered = previousOrders.filter(
      (o) => o.shipments.at(0)?.status === 'delivered',
    ).length

    const result: OrdersOverview = {
      range: { from: data.from, to: data.to },
      orders: {
        count: currentOrders.length,
        previousCount: previousOrders.length,
        daily: Array.from(dailyMap.values()),
      },
      itemsOrdered: {
        count: itemsOrdered,
        previousCount: previousItemsOrdered,
      },
      returns: {
        count: returnsCurrent.count ?? 0,
        previousCount: returnsPrevious.count ?? 0,
      },
      fulfilled: { count: fulfilled, previousCount: previousFulfilled },
      delivered: { count: delivered, previousCount: previousDelivered },
      failedOrCancelled: {
        count: failedOrCancelled,
        previousCount: previousFailedOrCancelled,
      },
    }
    overviewCache.set(cacheKey, {
      data: result,
      expiresAt: Date.now() + OVERVIEW_CACHE_TTL_MS,
    })
    return result
  })

export const getOrderById = createServerFn({ method: 'GET' })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<OrderWithDetails | null> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const { data: order, error } = await admin
      .from('orders')
      .select(
        '*, customer:customers(*), order_items(*), payments(*), shipments(*)',
      )
      .eq('id', data.id)
      .maybeSingle()
    if (error) throw error
    if (!order) return null

    const variantIds = Array.from(
      new Set(
        order.order_items
          .map((i) => i.variant_id)
          .filter((v): v is string => !!v),
      ),
    )
    const [
      variantInfoMap,
      { data: customerOrders, error: customerOrdersError },
      { data: returns, error: returnsError },
      discount,
      marketplacePriceMarkupPercent,
      missingItems,
      { data: packingPhoto, error: packingPhotoError },
    ] = await Promise.all([
      getVariantProductInfo(admin, variantIds),
      admin
        .from('orders')
        .select('status, cancellation_reason')
        .eq('customer_id', order.customer_id),
      admin
        .from('returns')
        .select(
          'id, reason, status, quantity, refund_amount_cents, requested_at, resolved_at',
        )
        .eq('order_id', data.id)
        .order('requested_at', { ascending: false }),
      order.discount_id
        ? admin
            .from('discounts')
            .select('title, code')
            .eq('id', order.discount_id)
            .maybeSingle()
            .then((r) => r.data)
        : Promise.resolve(null),
      order.source === 'shopee' || order.source === 'tiktok_shop'
        ? admin
            .from('marketplace_connections')
            .select('price_markup_percent')
            .eq('marketplace', order.source)
            .maybeSingle()
            .then((r) => r.data?.price_markup_percent ?? null)
        : Promise.resolve(null),
      loadOrderMissingItems(admin, data.id),
      admin
        .from('packing_photo_messages')
        .select('status, error, sent_at, attempted_at')
        .eq('order_id', data.id)
        .maybeSingle(),
    ])
    if (customerOrdersError) throw customerOrdersError
    if (packingPhotoError) throw packingPhotoError
    if (returnsError) throw returnsError

    const failedDeliveryCount = customerOrders.filter(
      (o) =>
        o.status === 'cancelled' && o.cancellation_reason === 'failed_delivery',
    ).length

    return {
      ...order,
      order_items: order.order_items.map((item) => {
        const info = item.variant_id
          ? variantInfoMap.get(item.variant_id)
          : undefined
        return {
          ...item,
          image_url: info?.imageUrl ?? null,
          product_id: info?.productId ?? null,
          current_price_cents: info?.priceCents ?? null,
        }
      }),
      returns,
      missing_items: missingItems,
      packing_photo: packingPhoto,
      discount,
      customerStats: {
        ordersCount: customerOrders.length,
        failedDeliveryCount,
      },
      marketplacePriceMarkupPercent,
    }
  })

export interface AdjacentOrderIds {
  previousOrderId: string | null
  nextOrderId: string | null
}

/**
 * "Previous"/"Next" relative to the order list's default sort (newest
 * first): previous is the next-newer order, next is the next-older one —
 * so stepping "Next" repeatedly walks the same direction paging through the
 * list would. Not scoped to whatever filters were active on the list page
 * the staff member came from — just global adjacency by placed_at.
 */
export const getAdjacentOrderIds = createServerFn({ method: 'GET' })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<AdjacentOrderIds> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const { data: current, error: currentError } = await admin
      .from('orders')
      .select('placed_at')
      .eq('id', data.id)
      .maybeSingle()
    if (currentError) throw currentError
    if (!current) return { previousOrderId: null, nextOrderId: null }

    const [
      { data: previous, error: previousError },
      { data: next, error: nextError },
    ] = await Promise.all([
      admin
        .from('orders')
        .select('id')
        .gt('placed_at', current.placed_at)
        .order('placed_at', { ascending: true })
        .limit(1)
        .maybeSingle(),
      admin
        .from('orders')
        .select('id')
        .lt('placed_at', current.placed_at)
        .order('placed_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ])
    if (previousError) throw previousError
    if (nextError) throw nextError

    return {
      previousOrderId: previous?.id ?? null,
      nextOrderId: next?.id ?? null,
    }
  })

export interface BulkFulfillmentOrder {
  id: string
  order_number: string
  shipping_address: Record<string, unknown>
  customer: Pick<Customer, 'full_name' | 'email' | 'phone'>
  order_items: Pick<
    OrderItem,
    'id' | 'product_name_snapshot' | 'variant_label_snapshot' | 'quantity'
  >[]
  shipments: Pick<
    Shipment,
    'carrier' | 'tracking_number' | 'tracking_url' | 'status'
  >[]
}

export const getOrdersForBulkFulfillment = createServerFn({ method: 'GET' })
  .validator(z.object({ orderIds: z.array(z.string().uuid()).min(1) }))
  .handler(async ({ data }): Promise<BulkFulfillmentOrder[]> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const { data: orders, error } = await admin
      .from('orders')
      .select(
        'id, order_number, shipping_address, customer:customers(full_name, email, phone), order_items(id, product_name_snapshot, variant_label_snapshot, quantity), shipments(carrier, tracking_number, tracking_url, status)',
      )
      .in('id', data.orderIds)
      .order('placed_at', { ascending: false })
    if (error) throw error
    return orders
  })

export const updateOrderStatus = createServerFn({ method: 'POST' })
  .validator(orderStatusUpdateSchema)
  .handler(async ({ data }): Promise<Order> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: current, error: readError } = await admin
      .from('orders')
      .select('status')
      .eq('id', data.orderId)
      .single()
    if (readError) throw readError

    const currentStatus = current.status
    if (!ALLOWED_TRANSITIONS[currentStatus].includes(data.status)) {
      throw new Error(
        `Cannot move an order from "${currentStatus}" to "${data.status}"`,
      )
    }

    const { data: order, error } = await admin
      .from('orders')
      .update({
        status: data.status,
        cancelled_at:
          data.status === 'cancelled' ? new Date().toISOString() : undefined,
      })
      .eq('id', data.orderId)
      .select('*')
      .single()
    if (error) throw error

    await logStaffActivity(staff, 'order.status_update', 'orders', order.id, {
      from: currentStatus,
      to: data.status,
    })
    return order
  })

/** Staff-editable internal notes — separate from orders.customer_notes
 *  (what the customer wrote at checkout, read-only). */
export const updateOrderNotes = createServerFn({ method: 'POST' })
  .validator(
    z.object({ orderId: z.string().uuid(), notes: z.string().max(2000) }),
  )
  .handler(async ({ data }): Promise<Order> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: order, error } = await admin
      .from('orders')
      .update({ notes: data.notes || null })
      .eq('id', data.orderId)
      .select('*')
      .single()
    if (error) throw error

    await logStaffActivity(staff, 'order.notes_update', 'orders', order.id, {})
    return order
  })

export const upsertShipment = createServerFn({ method: 'POST' })
  .validator(shipmentUpdateSchema)
  .handler(async ({ data }): Promise<Shipment> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: existing, error: readError } = await admin
      .from('shipments')
      .select('id, tracking_number')
      .eq('order_id', data.orderId)
      .maybeSingle<{ id: string; tracking_number: string | null }>()
    if (readError) throw readError

    const now = new Date().toISOString()
    const patch = {
      order_id: data.orderId,
      carrier: data.carrier ?? null,
      tracking_number: data.trackingNumber ?? null,
      tracking_url: data.trackingUrl ?? null,
      status: data.status,
      shipped_at: data.status === 'in_transit' ? now : undefined,
      delivered_at: data.status === 'delivered' ? now : undefined,
    }

    const { data: shipment, error } = existing
      ? await admin
          .from('shipments')
          .update(patch)
          .eq('id', existing.id)
          .select('*')
          .single()
      : await admin.from('shipments').insert(patch).select('*').single()
    if (error) throw error

    await logStaffActivity(
      staff,
      'order.shipment_update',
      'shipments',
      shipment.id,
      {
        orderId: data.orderId,
        status: data.status,
      },
    )

    // Tell the order's originating channel (TikTok Shop etc.) it's shipped —
    // best-effort: a failure here (e.g. an unmapped carrier, or the platform
    // API rejecting the call) shouldn't block staff from recording the
    // shipment on our own side, so it's swallowed rather than thrown.
    await pushFulfillmentUpdate(data.orderId).catch(() => {})

    // Only email when a tracking number actually just appeared/changed —
    // not on every status edit (e.g. in_transit -> delivered) for the same
    // number, which would otherwise re-notify the customer for no reason.
    const trackingChanged =
      Boolean(data.trackingNumber) &&
      data.trackingNumber !== existing?.tracking_number
    if (trackingChanged) {
      const { data: order } = await admin
        .from('orders')
        .select('order_number, shipping_address, source')
        .eq('id', data.orderId)
        .maybeSingle()
      // Shopee/TikTok orders carry the marketplace's own anonymized relay
      // address (e.g. ...@scs2.tiktok.com), never the buyer's real inbox —
      // same reasoning as the review-request cron skipping these sources
      // (see routes/api/cron/review-requests.ts). Those customers already
      // get tracking updates through the marketplace app itself.
      if (
        order &&
        order.source !== 'tiktok_shop' &&
        order.source !== 'shopee' &&
        order.source !== 'lazada'
      ) {
        const address =
          order.shipping_address as unknown as OrderShippingAddress
        void sendEmail({
          to: address.email,
          subject: shipmentTrackingEmailSubject(order.order_number),
          from: withDisplayName(
            'Spades Official Orders',
            process.env.RESEND_FROM_EMAIL_ORDERS,
          ),
          html: shipmentTrackingEmailHtml({
            orderNumber: order.order_number,
            carrier: data.carrier ?? null,
            trackingNumber: data.trackingNumber as string,
            trackingUrl: data.trackingUrl ?? null,
          }),
        }).catch((err: unknown) => {
          console.error('Failed to send shipment tracking email:', err)
        })
      }
    }

    return shipment
  })

/**
 * Lets staff add/remove/swap-size on an order that's still safe to change —
 * see isOrderItemsEditable (src/lib/admin/order-editability.ts) for the
 * exact eligibility rules (storefront/admin orders only, no captured online
 * payment, no shipment yet). The client submits the entire desired final
 * item list, not a diff — this function figures out what changed by
 * comparing it against what's currently in the database.
 */
export const updateOrderItems = createServerFn({ method: 'POST' })
  .validator(updateOrderItemsSchema)
  .handler(async ({ data }): Promise<Order> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: order, error } = await admin
      .from('orders')
      .select(
        'id, status, source, discount_id, market_markup_percent, shipping_address, is_cod, order_items(id, variant_id, quantity, unit_price_cents), payments(status), shipments(id)',
      )
      .eq('id', data.orderId)
      .single()
      .overrideTypes<
        {
          id: string
          status: OrderStatus
          source: OrderSource
          discount_id: string | null
          market_markup_percent: number | null
          shipping_address: Record<string, unknown>
          is_cod: boolean
          order_items: {
            id: string
            variant_id: string | null
            quantity: number
            unit_price_cents: number
          }[]
          payments: { status: Payment['status'] }[]
          shipments: { id: string }[]
        },
        { merge: false }
      >()
    if (error) throw error

    // Re-checked here even though the UI already hides "Edit items" for an
    // ineligible order — the order's state may have changed (a shipment
    // created in another tab, a payment just captured) in the seconds
    // between the page loading and this request landing.
    if (!isOrderItemsEditable(order)) {
      throw new Error('This order can no longer have its items edited.')
    }

    const existingItemIds = new Set(order.order_items.map((i) => i.id))
    for (const item of data.items) {
      if (item.id && !existingItemIds.has(item.id)) {
        throw new Error(
          'One of the submitted items does not belong to this order.',
        )
      }
    }
    const submittedVariantIds = data.items.map((i) => i.variantId)
    if (new Set(submittedVariantIds).size !== submittedVariantIds.length) {
      throw new Error(
        'The same size/variant was submitted more than once — change its quantity instead of adding it twice.',
      )
    }

    // Fetched fresh (today's price/active state) for every variant this
    // edit touches — both what's being kept/added and what's being removed
    // — never trusting anything the client already had cached.
    const allVariantIds = Array.from(
      new Set([
        ...submittedVariantIds,
        ...order.order_items
          .map((i) => i.variant_id)
          .filter((v): v is string => v !== null),
      ]),
    )
    const { data: variantRows, error: variantsError } = await admin
      .from('product_variants')
      .select('*, product:products(id, slug, name, images)')
      .in('id', allVariantIds)
    if (variantsError) throw variantsError
    const variantById = new Map(variantRows.map((v) => [v.id, v]))

    for (const item of data.items) {
      if (!variantById.has(item.variantId)) {
        throw new Error('One of the selected sizes/variants no longer exists.')
      }
    }

    // A line whose variant was deleted from the catalog since the order was
    // placed (order_items.variant_id is ON DELETE SET NULL) has no variant
    // to diff against or restock — it's left untouched by this mutation
    // entirely, regardless of what the client submitted, rather than being
    // silently deleted for "not appearing" in a submission it structurally
    // can never include (there's no variant id left to submit for it).
    const editableExisting = order.order_items.filter(
      (i): i is typeof i & { variant_id: string } => i.variant_id !== null,
    )

    function sumQuantityByVariant(
      items: { variantId: string; quantity: number }[],
    ): Map<string, number> {
      const totals = new Map<string, number>()
      for (const item of items) {
        totals.set(
          item.variantId,
          (totals.get(item.variantId) ?? 0) + item.quantity,
        )
      }
      return totals
    }
    const oldTotals = sumQuantityByVariant(
      editableExisting.map((i) => ({
        variantId: i.variant_id,
        quantity: i.quantity,
      })),
    )
    const newTotals = sumQuantityByVariant(data.items)
    const deltas = Array.from(
      new Set([...oldTotals.keys(), ...newTotals.keys()]),
      (variantId) => ({
        variantId,
        delta:
          (newTotals.get(variantId) ?? 0) - (oldTotals.get(variantId) ?? 0),
      }),
    ).filter((d) => d.delta !== 0)

    // Anything past 'pending_payment' already had its stock committed
    // (quantity_on_hand actually decremented) rather than merely reserved —
    // same rule restockCancelledOrder uses below.
    const wasCommitted = order.status !== 'pending_payment'

    // Increases (need available stock) are attempted first, entirely before
    // any order_items/orders row is touched. reserve_variant_stock is the
    // only RPC with an atomic availability check (commit_variant_stock is
    // an unconditional UPDATE with no guard) — so it's always called first
    // as the gate, then immediately committed if this order's stock was
    // already committed rather than merely reserved. Mirrors place-order.ts's
    // own reserve-then-rollback-on-failure pattern.
    const increased: {
      variantId: string
      quantity: number
      committed: boolean
    }[] = []
    async function unwindIncreases() {
      for (const inc of increased) {
        await admin.rpc(
          inc.committed ? 'restock_variant_stock' : 'release_variant_stock',
          {
            p_variant_id: inc.variantId,
            p_quantity: inc.quantity,
            p_reference_type: 'order_edit',
            p_reference_id: data.orderId,
          },
        )
      }
    }

    for (const inc of deltas.filter((d) => d.delta > 0)) {
      const variant = variantById.get(inc.variantId)!
      if (!variant.is_active) {
        await unwindIncreases()
        throw new Error(
          `"${variant.product.name}" (${[variant.size, variant.color, variant.style].filter(Boolean).join(' / ')}) is no longer available for sale.`,
        )
      }
      if (!variant.sku) {
        await unwindIncreases()
        throw new Error(
          `"${variant.product.name}" (${[variant.size, variant.color, variant.style].filter(Boolean).join(' / ')}) needs a SKU before it can be added to an order — fill it in on the product page first.`,
        )
      }

      const { data: ok, error: reserveError } = await admin.rpc(
        'reserve_variant_stock',
        {
          p_variant_id: inc.variantId,
          p_quantity: inc.delta,
          p_reference_type: 'order_edit',
          p_reference_id: data.orderId,
        },
      )
      if (reserveError || !ok) {
        await unwindIncreases()
        throw new Error(
          `Not enough stock for "${variant.product.name}" (${[variant.size, variant.color, variant.style].filter(Boolean).join(' / ')}).`,
        )
      }
      const entry = {
        variantId: inc.variantId,
        quantity: inc.delta,
        committed: false,
      }
      increased.push(entry)

      if (wasCommitted) {
        const { error: commitError } = await admin.rpc('commit_variant_stock', {
          p_variant_id: inc.variantId,
          p_quantity: inc.delta,
          p_reference_type: 'order_edit',
          p_reference_id: data.orderId,
        })
        if (commitError) {
          await unwindIncreases()
          throw commitError
        }
        entry.committed = true
      }
    }

    // Only reached once every increase above succeeded — safe to give stock
    // back for anything that decreased.
    for (const dec of deltas.filter((d) => d.delta < 0)) {
      await admin.rpc(
        wasCommitted ? 'restock_variant_stock' : 'release_variant_stock',
        {
          p_variant_id: dec.variantId,
          p_quantity: -dec.delta,
          p_reference_type: 'order_edit',
          p_reference_id: data.orderId,
        },
      )
    }

    // Build the finalized item list once — reused for both the order_items
    // writes below and the discount recompute further down.
    const finalizedItems = data.items.map((item) => {
      const variant = variantById.get(item.variantId)!
      const existing = item.id
        ? editableExisting.find((i) => i.id === item.id)
        : undefined
      // A pure quantity edit on the same variant keeps the originally-
      // charged price — never retroactively reprice something the customer
      // already agreed to at checkout. A new line or a variant swap is
      // priced at today's catalog price instead.
      const unchangedVariant = existing?.variant_id === item.variantId
      const unitPriceCents =
        existing && unchangedVariant
          ? existing.unit_price_cents
          : variant.price_cents
      return { id: item.id, variant, quantity: item.quantity, unitPriceCents }
    })

    const removedIds = editableExisting
      .filter((i) => !finalizedItems.some((f) => f.id === i.id))
      .map((i) => i.id)
    if (removedIds.length > 0) {
      const { error: deleteError } = await admin
        .from('order_items')
        .delete()
        .in('id', removedIds)
      if (deleteError) throw deleteError
    }

    for (const item of finalizedItems) {
      const lineSubtotalCents = item.unitPriceCents * item.quantity
      const row = {
        order_id: data.orderId,
        variant_id: item.variant.id,
        product_name_snapshot: item.variant.product.name,
        variant_label_snapshot:
          [item.variant.size, item.variant.color, item.variant.style]
            .filter(Boolean)
            .join(' / ') || null,
        sku_snapshot: item.variant.sku ?? '',
        unit_price_cents: item.unitPriceCents,
        quantity: item.quantity,
        line_subtotal_cents: lineSubtotalCents,
        line_discount_cents: 0,
        line_total_cents: lineSubtotalCents,
      }

      if (item.id) {
        const { error: itemUpdateError } = await admin
          .from('order_items')
          .update(row)
          .eq('id', item.id)
        if (itemUpdateError) throw itemUpdateError
      } else {
        const { error: insertError } = await admin
          .from('order_items')
          .insert(row)
        if (insertError) throw insertError
      }
    }

    // Recompute order-level totals, reusing the exact same discount/
    // shipping/markup logic place-order.ts uses at checkout.
    const syntheticItems: CartItemWithVariant[] = finalizedItems.map(
      (item) => ({
        id: item.id ?? item.variant.id,
        cart_id: '',
        variant_id: item.variant.id,
        quantity: item.quantity,
        price_cents_snapshot: item.unitPriceCents,
        created_at: '',
        updated_at: '',
        variant: item.variant,
      }),
    )

    let itemDiscounts: { cartItemId: string; discountedAmountCents: number }[] =
      []
    let discountCents = 0
    let excludesFreeShipping = false
    if (order.discount_id) {
      const applied = await resolveDiscountForCart(
        admin,
        order.discount_id,
        syntheticItems,
      )
      discountCents = applied?.amountCents ?? 0
      itemDiscounts = applied?.itemBreakdown ?? []
      excludesFreeShipping = applied?.excludesFreeShipping ?? false
    }

    const rawSubtotalCents = finalizedItems.reduce(
      (sum, item) => sum + item.unitPriceCents * item.quantity,
      0,
    )
    const subtotalCents = applyMarketMarkup(
      rawSubtotalCents,
      order.market_markup_percent ?? undefined,
    )

    discountCents = applyMarketMarkup(
      discountCents,
      order.market_markup_percent ?? undefined,
    )
    const charged = chargedItemAmounts(
      subtotalCents,
      discountCents,
      syntheticItems.map((item) => ({
        subtotal: item.quantity * item.price_cents_snapshot,
        discount:
          itemDiscounts.find((entry) => entry.cartItemId === item.id)
            ?.discountedAmountCents ?? 0,
      })),
    )
    for (const [index, item] of finalizedItems.entries()) {
      const { error: snapshotError } = await admin
        .from('order_items')
        .update({
          charged_product_cents: charged[index].chargedProductCents,
          charged_discount_cents: charged[index].chargedDiscountCents,
          // The order is still editable and unpaid; this is the cost at its revised agreement.
          unit_cost_cents_snapshot: item.variant.cost_cents,
        })
        .eq('order_id', data.orderId)
        .eq('variant_id', item.variant.id)
      if (snapshotError) throw snapshotError
    }

    const address = order.shipping_address as unknown as OrderShippingAddress
    const country = address.country ?? 'PH'
    let exchangeRates: ExchangeRates = {}
    let marketShipping: MarketShippingConfig | undefined
    if (country !== 'PH') {
      const { data: rateRows } = await admin
        .from('exchange_rates')
        .select('currency, rate_to_php')
      exchangeRates = Object.fromEntries(
        (rateRows ?? []).map((r) => [r.currency, r.rate_to_php]),
      )
      const { data: marketRow } = await admin
        .from('markets')
        .select(
          'shipping_price_cents, shipping_currency, free_shipping_min_subtotal_cents, free_shipping_min_items, market_countries!inner(country_code)',
        )
        .eq('is_active', true)
        .eq('market_countries.country_code', country)
        .maybeSingle()
      if (marketRow) {
        marketShipping = {
          shippingPriceCents: marketRow.shipping_price_cents,
          shippingCurrency: marketRow.shipping_currency,
          freeShippingMinSubtotalCents:
            marketRow.free_shipping_min_subtotal_cents,
          freeShippingMinItems: marketRow.free_shipping_min_items,
        }
      }
    }

    const itemCount = finalizedItems.reduce(
      (sum, item) => sum + item.quantity,
      0,
    )
    const shippingCents = shippingCostCents(
      country,
      address.region,
      address.province,
      subtotalCents - discountCents,
      itemCount,
      exchangeRates,
      marketShipping,
      excludesFreeShipping,
    )
    const totalCents = Math.max(
      0,
      subtotalCents - discountCents + shippingCents,
    )

    const { data: updatedOrder, error: updateOrderError } = await admin
      .from('orders')
      .update({
        subtotal_cents: subtotalCents,
        discount_cents: discountCents,
        // The saved per-discount lines no longer match after an edit; admin
        // falls back to the single combined Discount line.
        discount_breakdown: null,
        shipping_cents: shippingCents,
        total_cents: totalCents,
      })
      .eq('id', data.orderId)
      .select('*')
      .single()
    if (updateOrderError) throw updateOrderError

    await logStaffActivity(
      staff,
      'order.items_update',
      'orders',
      data.orderId,
      {
        before: editableExisting.map((i) => ({
          variantId: i.variant_id,
          quantity: i.quantity,
        })),
        after: data.items,
        stockMovements: deltas,
        customerEmailed: Boolean(data.notifyCustomer),
      },
    )

    if (data.notifyCustomer) {
      sendOrderUpdatedEmail(admin, updatedOrder)
    }

    return updatedOrder
  })

/**
 * Fire-and-forget "your order has been updated" email after staff edit a
 * storefront order's items. Never blocks or fails the edit itself, same as
 * the other customer emails in this file. Marketplace orders are skipped
 * (their customer email is a relay address).
 */
function sendOrderUpdatedEmail(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  order: Order,
): void {
  if (order.source !== 'storefront') return

  void (async () => {
    const [
      { data: customer, error: customerError },
      { data: items, error: itemsError },
    ] = await Promise.all([
      admin
        .from('customers')
        .select('email, full_name')
        .eq('id', order.customer_id)
        .single(),
      admin
        .from('order_items')
        .select('product_name_snapshot, variant_label_snapshot, quantity')
        .eq('order_id', order.id),
    ])
    if (customerError) throw customerError
    if (itemsError) throw itemsError

    const subject = orderUpdatedEmailSubject(order.order_number)
    const html = orderUpdatedEmailHtml({
      orderNumber: order.order_number,
      customerFirstName: customer.full_name?.split(' ')[0] ?? null,
      items: items.map((i) => ({
        name: i.product_name_snapshot,
        variantLabel: i.variant_label_snapshot,
        quantity: i.quantity,
      })),
      subtotalCents: order.subtotal_cents,
      discountCents: order.discount_cents,
      shippingCents: order.shipping_cents,
      totalCents: order.total_cents,
      isCod: order.is_cod,
    })
    const from = withDisplayName(
      'Spades Official Orders',
      process.env.RESEND_FROM_EMAIL_ORDERS,
    )

    const sent = await sendEmail({
      to: customer.email,
      subject,
      html,
      from,
      replyTo: inboundReplyToAddress(order.id),
    })

    const { error: insertError } = await admin
      .from('order_email_messages')
      .insert({
        order_id: order.id,
        direction: 'outbound',
        subject,
        body_html: html,
        from_address: from ?? process.env.RESEND_FROM_EMAIL ?? '',
        to_address: customer.email,
        resend_email_id: sent.id,
      })
    if (insertError) throw insertError
  })().catch((err: unknown) => {
    console.error('Failed to send order-updated email:', err)
  })
}

/**
 * Reverses stock for one cancelled order's line items. Orders still in
 * 'pending_payment' only ever had stock *reserved* (release_variant_stock
 * undoes that). Anything past that point (paid/processing/packed) went
 * through commit_variant_stock, which already decremented quantity_on_hand
 * — restock_variant_stock is the only way to put that back.
 *
 * A pre-order line that hasn't had its stock arrive yet (order's
 * pre_order_ready_at still null) was never reserved against real inventory
 * at all — it's sitting in pre_order_reserved instead (see place-order.ts),
 * so it needs release_pre_order_stock, not release/restock_variant_stock,
 * regardless of the order's payment status. Once receivePreOrderStock has
 * migrated it onto the real ('main') location, it's indistinguishable from
 * a normal line and the usual restock/release logic applies.
 */
/** variant_id -> units the order's Returned Items checks put back in stock. */
async function unitsRestockedByReturnedChecks(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  orderId: string,
): Promise<Map<string, number>> {
  const { data, error } = await admin
    .from('returned_item_checks')
    .select('restocked_quantity, order_item:order_items(variant_id)')
    .eq('order_id', orderId)
    .eq('kind', 'rts')
    .gt('restocked_quantity', 0)
  // Before migration 0164 there's nothing to subtract.
  if (error) return new Map()
  const byVariant = new Map<string, number>()
  for (const row of data as unknown as {
    restocked_quantity: number
    order_item: { variant_id: string | null } | null
  }[]) {
    const variantId = row.order_item?.variant_id
    if (!variantId) continue
    byVariant.set(
      variantId,
      (byVariant.get(variantId) ?? 0) + row.restocked_quantity,
    )
  }
  return byVariant
}

async function restockCancelledOrder(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  orderId: string,
  currentStatus: OrderStatus,
  preOrderReadyAt: string | null,
  items: (Pick<OrderItem, 'variant_id' | 'quantity' | 'is_pre_order'> & {
    /** Marketplace line that never took stock on import — skip it. */
    stock_commit_failed?: boolean
  })[],
) {
  const wasCommitted = currentStatus !== 'pending_payment'
  // A marketplace line that never took stock is skipped — unless the order
  // already shipped, in which case the unit physically existed and is back.
  const hasShipped =
    currentStatus === 'shipped' || currentStatus === 'delivered'
  const rpcName = wasCommitted
    ? 'restock_variant_stock'
    : 'release_variant_stock'
  const itemsWithVariant: {
    variant_id: string
    quantity: number
    is_pre_order: boolean
  }[] = []
  // Units staff already put back by checking them on Returns Management
  // (a scanned website parcel, migration 0164) aren't restocked twice.
  const alreadyBack = wasCommitted
    ? await unitsRestockedByReturnedChecks(admin, orderId)
    : new Map<string, number>()
  for (const item of items) {
    if (item.variant_id && !(item.stock_commit_failed && !hasShipped)) {
      const back = Math.min(
        item.quantity,
        alreadyBack.get(item.variant_id) ?? 0,
      )
      if (back > 0)
        alreadyBack.set(
          item.variant_id,
          (alreadyBack.get(item.variant_id) ?? 0) - back,
        )
      if (item.quantity - back <= 0) continue
      itemsWithVariant.push({
        variant_id: item.variant_id,
        quantity: item.quantity - back,
        is_pre_order: item.is_pre_order,
      })
    }
  }
  await Promise.all(
    itemsWithVariant.map((item) =>
      item.is_pre_order && !preOrderReadyAt
        ? admin.rpc('release_pre_order_stock', {
            p_variant_id: item.variant_id,
            p_quantity: item.quantity,
          })
        : admin.rpc(rpcName, {
            p_variant_id: item.variant_id,
            p_quantity: item.quantity,
            p_reference_type: 'order_cancel',
            p_reference_id: orderId,
          }),
    ),
  )
}

/**
 * Fire-and-forget: a customer-facing notice that their storefront order
 * failed to deliver, with a "did you actually receive it?" prompt (see
 * failed-delivery.ts's own header comment for why that's phrased neutrally)
 * and a one-click reorder link nudging online payment over COD next time.
 * Never blocks or fails the cancellation itself — matches the same
 * resilience the shipment-tracking email already has elsewhere in this
 * file. Marketplace orders are skipped: their "customer email" is a
 * relay address that can't receive or route a reply anywhere real.
 */
function sendFailedDeliveryEmail(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  order: Order,
): void {
  if (order.source !== 'storefront') return

  void (async () => {
    const { data: customer, error: customerError } = await admin
      .from('customers')
      .select('email, full_name')
      .eq('id', order.customer_id)
      .single()
    if (customerError) throw customerError

    const hostname = primaryHostnameFor(order.brand as Brand)
    if (!hostname) return

    const html = failedDeliveryEmailHtml({
      orderNumber: order.order_number,
      customerFirstName: customer.full_name?.split(' ')[0] ?? null,
      reorderUrl: `https://${hostname}/reorder/${order.id}`,
    })

    const sent = await sendEmail({
      to: customer.email,
      subject: failedDeliveryEmailSubject(order.order_number),
      html,
      from: withDisplayName(
        'Spades Official Orders',
        process.env.RESEND_FROM_EMAIL_ORDERS,
      ),
      replyTo: inboundReplyToAddress(order.id),
    })

    const { error: insertError } = await admin
      .from('order_email_messages')
      .insert({
        order_id: order.id,
        direction: 'outbound',
        subject: failedDeliveryEmailSubject(order.order_number),
        body_html: html,
        from_address:
          withDisplayName(
            'Spades Official Orders',
            process.env.RESEND_FROM_EMAIL_ORDERS,
          ) ??
          process.env.RESEND_FROM_EMAIL ??
          '',
        to_address: customer.email,
        resend_email_id: sent.id,
      })
    if (insertError) throw insertError
  })().catch((err: unknown) => {
    console.error('Failed to send failed-delivery email:', err)
  })
}

/**
 * Tells customers their storefront order was cancelled because something ran
 * out. Runs after the response (waitUntil) and never fails the cancellation.
 * One order at a time, so a big bulk cancel stays under the email provider's
 * rate limit. Marketplace orders are skipped for the same reason as above.
 */
function sendOutOfStockEmails(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  cancelled: { order: Order; outOfStockItems: string[] }[],
): void {
  waitUntil(
    (async () => {
      for (const { order, outOfStockItems } of cancelled) {
        if (order.source !== 'storefront') continue
        try {
          await sendOutOfStockEmail(admin, order, outOfStockItems)
        } catch (err) {
          console.error(
            `Failed to send out-of-stock email for ${order.order_number}:`,
            err,
          )
        }
      }
    })(),
  )
}

async function sendOutOfStockEmail(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  order: Order,
  outOfStockItems: string[],
): Promise<void> {
  const hostname = primaryHostnameFor(order.brand as Brand)
  if (!hostname) return
  const [
    { data: customer, error: customerError },
    { data: payments, error: paymentsError },
  ] = await Promise.all([
    admin
      .from('customers')
      .select('email, full_name')
      .eq('id', order.customer_id)
      .single(),
    admin
      .from('payments')
      .select('id')
      .eq('order_id', order.id)
      .in('status', ['captured', 'partially_refunded'])
      .limit(1),
  ])
  if (customerError) throw customerError
  if (paymentsError) throw paymentsError

  const subject = outOfStockCancelledEmailSubject(order.order_number)
  const html = outOfStockCancelledEmailHtml({
    orderNumber: order.order_number,
    customerFirstName: customer.full_name?.split(' ')[0] ?? null,
    outOfStockItems,
    isPaid: payments.length > 0,
    shopUrl: `https://${hostname}/`,
  })
  const from = withDisplayName(
    'Spades Official Orders',
    process.env.RESEND_FROM_EMAIL_ORDERS,
  )
  const sent = await sendEmail({
    to: customer.email,
    subject,
    html,
    from,
    replyTo: inboundReplyToAddress(order.id),
  })
  // No id: a placeholder address, so nothing was actually sent.
  if (!sent.id) return

  const { error: insertError } = await admin
    .from('order_email_messages')
    .insert({
      order_id: order.id,
      direction: 'outbound',
      subject,
      body_html: html,
      from_address: from ?? process.env.RESEND_FROM_EMAIL ?? '',
      to_address: customer.email,
      resend_email_id: sent.id,
    })
  if (insertError) throw insertError
}

export const cancelOrder = createServerFn({ method: 'POST' })
  .validator(cancelOrderSchema)
  .handler(async ({ data }): Promise<Order> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: current, error: readError } = await admin
      .from('orders')
      .select('status, pre_order_ready_at')
      .eq('id', data.orderId)
      .single()
    if (readError) throw readError

    const currentStatus = current.status
    if (!ALLOWED_TRANSITIONS[currentStatus].includes('cancelled')) {
      throw new Error(`Cannot cancel an order with status "${currentStatus}"`)
    }

    if (data.restock) {
      const [{ data: items, error: itemsError }, missingByItem] =
        await Promise.all([
          admin
            .from('order_items')
            .select(
              'id, variant_id, quantity, is_pre_order, stock_commit_failed',
            )
            .eq('order_id', data.orderId),
          loadMissingQuantities(admin, [data.orderId]),
        ])
      if (itemsError) throw itemsError
      // Units recorded missing from the returned parcel aren't here to
      // put back.
      await restockCancelledOrder(
        admin,
        data.orderId,
        currentStatus,
        current.pre_order_ready_at,
        items
          .map((item) => ({
            ...item,
            quantity: restockableQuantity(
              item.quantity,
              missingByItem.get(item.id),
            ),
          }))
          .filter((item) => item.quantity > 0),
      )
    }

    // Which lines were missing, for 'out_of_stock' only — shown on the
    // cancelled order ("Out of stock: …") so staff know what ran out.
    const outOfStockItems =
      data.reason === 'out_of_stock' ? (data.outOfStockItems ?? []) : []
    let outOfStockLines: {
      id: string
      variant_id: string | null
      product_name_snapshot: string
      variant_label_snapshot: string | null
    }[] = []
    if (outOfStockItems.length > 0) {
      const { data: lines, error: linesError } = await admin
        .from('order_items')
        .select('id, variant_id, product_name_snapshot, variant_label_snapshot')
        .eq('order_id', data.orderId)
        .in(
          'id',
          outOfStockItems.map((i) => i.orderItemId),
        )
      if (linesError) throw linesError
      outOfStockLines = lines
    }
    const outOfStockNames = outOfStockLines.map((l) =>
      l.variant_label_snapshot
        ? `${l.product_name_snapshot} (${l.variant_label_snapshot})`
        : l.product_name_snapshot,
    )
    const cancellationDetail =
      outOfStockNames.length > 0
        ? `Out of stock: ${outOfStockNames.join(', ')}`
        : undefined

    const { data: order, error } = await admin
      .from('orders')
      .update({
        status: 'cancelled',
        cancelled_at: new Date().toISOString(),
        cancellation_reason: data.reason,
        call_needed_since: null,
        ...(cancellationDetail
          ? { cancellation_detail: cancellationDetail }
          : {}),
      })
      .eq('id', data.orderId)
      .select('*')
      .single()
    if (error) throw error

    // Staff's counted stock for each missing variant, applied after the
    // restock above so the final available number is exactly what they
    // typed (otherwise restocking this order's own units would add back
    // stock that isn't physically there).
    for (const item of outOfStockItems) {
      if (item.availableQuantity === null) continue
      const line = outOfStockLines.find((l) => l.id === item.orderItemId)
      if (!line?.variant_id) continue
      const { data: inv, error: invError } = await admin
        .from('inventory')
        .select('quantity_available')
        .eq('variant_id', line.variant_id)
        .eq('location_code', 'main')
        .single()
      if (invError) throw invError
      const delta = item.availableQuantity - inv.quantity_available
      if (delta !== 0) {
        const { applyInventoryDelta } = await import('./inventory-adjust')
        await applyInventoryDelta(
          admin,
          staff,
          line.variant_id,
          delta,
          `Out of stock on ${order.order_number}`,
        )
      }
    }

    await logStaffActivity(staff, 'order.cancel', 'orders', order.id, {
      from: currentStatus,
      restocked: data.restock,
      reason: data.reason,
      ...(outOfStockItems.length > 0 ? { outOfStockItems } : {}),
    })
    if (data.reason === 'failed_delivery') {
      sendFailedDeliveryEmail(admin, order)
    } else if (data.reason === 'out_of_stock') {
      sendOutOfStockEmails(admin, [{ order, outOfStockItems: outOfStockNames }])
    }
    return order
  })

export const bulkCancelOrders = createServerFn({ method: 'POST' })
  .validator(bulkCancelOrdersSchema)
  .handler(
    async ({ data }): Promise<{ cancelled: number; skipped: number }> => {
      const staff = await requireStaff(MANAGE_ROLES)
      const admin = getSupabaseAdminClient()

      const { data: orders, error: readError } = await admin
        .from('orders')
        .select('id, status, pre_order_ready_at')
        .in('id', data.orderIds)
      if (readError) throw readError

      // Failed delivery: staff ticked which items the courier actually
      // brought back. Anything not returned was lost in transit, so it is
      // recorded on the line and never restocked.
      const returnedByItem = new Map<string, number>()
      if (data.reason === 'failed_delivery') {
        for (const r of data.returnedItems ?? []) {
          returnedByItem.set(r.orderItemId, r.returnedQuantity)
        }
      }

      const { data: fetchedItems, error: itemsError } =
        data.restock || returnedByItem.size > 0
          ? await admin
              .from('order_items')
              .select(
                'id, order_id, variant_id, quantity, is_pre_order, product_name_snapshot, variant_label_snapshot, stock_commit_failed',
              )
              .in('order_id', data.orderIds)
          : { data: [], error: null }
      if (itemsError) throw itemsError
      // Lines not in this checklist may still have missing units recorded
      // earlier on the order page — those aren't restocked either.
      const missingByItem = data.restock
        ? await loadMissingQuantities(admin, data.orderIds)
        : new Map<string, number>()
      const allItems = fetchedItems.map((item) => {
        const returned = returnedByItem.get(item.id)
        return returned === undefined
          ? { ...item, returnedQuantity: null }
          : { ...item, returnedQuantity: Math.min(returned, item.quantity) }
      })
      const itemsByOrder = new Map<string, typeof allItems>()
      for (const item of allItems) {
        const list = itemsByOrder.get(item.order_id) ?? []
        list.push(item)
        itemsByOrder.set(item.order_id, list)
      }

      // Each order is independent, so cancelling them one at a time bought
      // nothing but latency — a bulk selection of 20+ orders was paying a
      // full round trip per order, sequentially.
      const outOfStockOrders: { order: Order; outOfStockItems: string[] }[] = []
      const wasCancelled: boolean[] = await Promise.all(
        orders.map(async (order) => {
          const currentStatus = order.status
          if (!ALLOWED_TRANSITIONS[currentStatus].includes('cancelled')) {
            return false
          }

          const orderItems = itemsByOrder.get(order.id) ?? []
          if (data.restock) {
            await restockCancelledOrder(
              admin,
              order.id,
              currentStatus,
              order.pre_order_ready_at,
              orderItems
                .map((item) => ({
                  ...item,
                  quantity:
                    item.returnedQuantity ??
                    restockableQuantity(
                      item.quantity,
                      missingByItem.get(item.id),
                    ),
                  // Staff counted the returned units in hand, so they're
                  // real stock even if the import never took them.
                  stock_commit_failed:
                    item.returnedQuantity === null && item.stock_commit_failed,
                }))
                .filter((item) => item.quantity > 0),
            )
          }

          const checkedItems = orderItems.filter(
            (item) => item.returnedQuantity !== null,
          )
          await Promise.all(
            checkedItems.map(async (item) => {
              const { error: lineError } = await admin
                .from('order_items')
                .update({ returned_quantity: item.returnedQuantity })
                .eq('id', item.id)
              if (lineError) throw lineError
            }),
          )
          // The checklist is the parcel check: record what didn't come
          // back on the Missing Items page (and clear lines now complete).
          if (checkedItems.length > 0) {
            await applyMissingItemCounts(
              admin,
              staff,
              checkedItems.map((item) => ({
                orderId: order.id,
                orderItemId: item.id,
                variantId: item.variant_id,
                quantityMissing: item.quantity - item.returnedQuantity,
              })),
            )
          }
          const notReturned = checkedItems
            .filter((item) => (item.returnedQuantity ?? 0) < item.quantity)
            .map((item) => ({
              orderItemId: item.id,
              product: item.variant_label_snapshot
                ? `${item.product_name_snapshot} (${item.variant_label_snapshot})`
                : item.product_name_snapshot,
              missing: item.quantity - (item.returnedQuantity ?? 0),
            }))

          const { data: updated, error: updateError } = await admin
            .from('orders')
            .update({
              status: 'cancelled',
              cancelled_at: new Date().toISOString(),
              cancellation_reason: data.reason,
              call_needed_since: null,
            })
            .eq('id', order.id)
            .select('*')
            .single()
          if (updateError) throw updateError

          await logStaffActivity(staff, 'order.cancel', 'orders', order.id, {
            from: currentStatus,
            restocked: data.restock,
            reason: data.reason,
            bulk: true,
            ...(notReturned.length > 0 ? { notReturned } : {}),
          })
          if (data.reason === 'failed_delivery') {
            sendFailedDeliveryEmail(admin, updated)
          } else if (data.reason === 'out_of_stock') {
            outOfStockOrders.push({ order: updated, outOfStockItems: [] })
          }
          return true
        }),
      )

      if (outOfStockOrders.length > 0) {
        sendOutOfStockEmails(admin, outOfStockOrders)
      }

      const cancelled = wasCancelled.filter(Boolean).length
      const skipped = wasCancelled.length - cancelled

      return { cancelled, skipped }
    },
  )

export interface LalamoveOrderItemRow {
  id: string
  productName: string
  variantLabel: string | null
  quantity: number
  imageUrl: string | null
}

export interface LalamoveOrderRow {
  id: string
  orderNumber: string
  status: OrderStatus
  placedAt: string
  totalCents: number
  recipientName: string
  recipientEmail: string
  lalamoveInfo: LalamoveInfo | null
  items: LalamoveOrderItemRow[]
  shipment: {
    trackingNumber: string | null
    trackingUrl: string | null
    status: ShipmentStatus
  } | null
}

/** Every Lalamove-shipping order, newest first — powers the admin Lalamove
 *  Orders page (src/routes/admin/orders/lalamove.tsx), where staff confirm
 *  and book the ones still waiting, and check status on the ones already
 *  booked. Includes order items (with product images) so staff can see
 *  what to pack without opening each order individually. */
export const getLalamoveOrders = createServerFn({ method: 'GET' }).handler(
  async (): Promise<LalamoveOrderRow[]> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const { data, error } = await admin
      .from('orders')
      .select(
        'id, order_number, status, placed_at, total_cents, shipping_address, lalamove_info, shipments(tracking_number, tracking_url, status), order_items(id, product_name_snapshot, variant_label_snapshot, quantity, variant_id)',
      )
      .eq('shipping_method', 'lalamove')
      .order('placed_at', { ascending: false })
    if (error) throw error

    // The hand-written Database type (types/database.types.ts) has no
    // Relationships metadata for orders/shipments/order_items, so
    // postgrest-js can't infer this embedded select — cast to the shape it
    // actually returns.
    const rows = data as unknown as {
      id: string
      order_number: string
      status: OrderStatus
      placed_at: string
      total_cents: number
      shipping_address: Record<string, unknown>
      lalamove_info: LalamoveInfo | null
      shipments: Pick<Shipment, 'tracking_number' | 'tracking_url' | 'status'>[]
      order_items: {
        id: string
        product_name_snapshot: string
        variant_label_snapshot: string | null
        quantity: number
        variant_id: string | null
      }[]
    }[]

    const variantIds = Array.from(
      new Set(
        rows
          .flatMap((o) => o.order_items)
          .map((i) => i.variant_id)
          .filter((v): v is string => v !== null),
      ),
    )
    const variantInfoMap = await getVariantProductInfo(admin, variantIds)

    return rows.map((order) => {
      const address = order.shipping_address as unknown as OrderShippingAddress
      const hasShipment = order.shipments.length > 0
      const shipment = order.shipments[0]
      return {
        id: order.id,
        orderNumber: order.order_number,
        status: order.status,
        placedAt: order.placed_at,
        totalCents: order.total_cents,
        recipientName: address.recipientName,
        recipientEmail: address.email,
        lalamoveInfo: order.lalamove_info,
        items: order.order_items.map((item) => ({
          id: item.id,
          productName: item.product_name_snapshot,
          variantLabel: item.variant_label_snapshot,
          quantity: item.quantity,
          imageUrl: item.variant_id
            ? (variantInfoMap.get(item.variant_id)?.imageUrl ?? null)
            : null,
        })),
        shipment: hasShipment
          ? {
              trackingNumber: shipment.tracking_number,
              trackingUrl: shipment.tracking_url,
              status: shipment.status,
            }
          : null,
      }
    })
  },
)

/** Lalamove's own order-status enum -> this app's shipment_status enum.
 *  ASSIGNING_DRIVER/ON_GOING map to 'packed' (booked, not yet physically
 *  moving) rather than 'in_transit' — that's reserved for PICKED_UP, once
 *  the rider actually has the parcel. Unrecognized/future Lalamove statuses
 *  fall back to 'pending' rather than guessing. */
function mapLalamoveStatus(lalamoveStatus: string): ShipmentStatus {
  switch (lalamoveStatus) {
    case 'ASSIGNING_DRIVER':
    case 'ON_GOING':
      return 'packed'
    case 'PICKED_UP':
      return 'in_transit'
    case 'COMPLETED':
      return 'delivered'
    case 'CANCELED':
    case 'REJECTED':
    case 'EXPIRED':
      return 'failed'
    default:
      return 'pending'
  }
}

const bookLalamoveShipmentSchema = z.object({
  orderId: z.string().uuid(),
  pickupContactName: z.string().trim().min(1).max(120),
  pickupContactPhone: z.string().trim().min(1).max(30),
})

/**
 * Staff's "confirm and book" action for a paid Lalamove order — the pending
 * quotation/pin captured at checkout (orders.lalamove_info) only becomes a
 * real courier trip here. Deliberately does NOT create the `shipments` row
 * until this succeeds: inserting one earlier would've flipped
 * orders.has_shipment true via the trigger in
 * 0048_orders_has_shipment.sql, wrongly showing an unbooked order as
 * "Fulfilled" in the admin Orders list.
 */
export const bookLalamoveShipment = createServerFn({ method: 'POST' })
  .validator(bookLalamoveShipmentSchema)
  .handler(async ({ data }): Promise<Shipment> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: order, error: orderError } = await admin
      .from('orders')
      .select(
        'id, order_number, status, shipping_method, lalamove_info, shipping_address',
      )
      .eq('id', data.orderId)
      .single()
    if (orderError) throw orderError
    if (order.shipping_method !== 'lalamove') {
      throw new Error('This order is not a Lalamove delivery.')
    }
    if (!order.lalamove_info) {
      throw new Error('This order has no stored Lalamove delivery pin.')
    }
    if (order.status !== 'paid' && order.status !== 'processing') {
      throw new Error(
        `Cannot book Lalamove for an order that's ${order.status}.`,
      )
    }

    const { data: existingShipment } = await admin
      .from('shipments')
      .select('id')
      .eq('order_id', data.orderId)
      .maybeSingle()
    if (existingShipment) {
      throw new Error('This order already has a Lalamove booking.')
    }

    const address = order.shipping_address as unknown as OrderShippingAddress
    const info = order.lalamove_info

    // The checkout-time quotation is long expired (5-minute validity) by
    // the time staff books — always fetch a fresh one right before booking.
    const quotation = await getLalamoveQuotation({
      dropoffLat: info.dropoffLat,
      dropoffLng: info.dropoffLng,
      dropoffAddress: info.dropoffAddress,
    })

    // Delivery fee was already charged online at checkout — nothing for
    // the rider to collect from the recipient.
    const booking = await placeLalamoveOrder({
      quotationId: quotation.quotationId,
      pickupStopId: quotation.pickupStopId,
      dropoffStopId: quotation.dropoffStopId,
      senderName: data.pickupContactName,
      senderPhone: data.pickupContactPhone,
      recipientName: address.recipientName,
      recipientPhone: address.phone,
    })

    const { data: shipment, error: shipmentError } = await admin
      .from('shipments')
      .insert({
        order_id: data.orderId,
        carrier: 'lalamove',
        tracking_number: booking.lalamoveOrderId,
        tracking_url: booking.shareLink,
        status: mapLalamoveStatus(booking.status),
        raw_payload: { quotation, booking: booking.raw },
      })
      .select('*')
      .single()
    if (shipmentError) throw shipmentError

    if (order.status === 'paid') {
      await admin
        .from('orders')
        .update({ status: 'processing' })
        .eq('id', data.orderId)
    }

    await logStaffActivity(
      staff,
      'order.lalamove_booked',
      'shipments',
      shipment.id,
      {
        orderId: data.orderId,
        lalamoveOrderId: booking.lalamoveOrderId,
        feeCents: quotation.feeCents,
      },
    )

    // Best-effort — a Resend outage shouldn't block the booking itself,
    // which has already succeeded with a real Lalamove driver by this point.
    void sendEmail({
      to: address.email,
      subject: shipmentTrackingEmailSubject(order.order_number),
      from: withDisplayName(
        'Spades Official Orders',
        process.env.RESEND_FROM_EMAIL_ORDERS,
      ),
      html: shipmentTrackingEmailHtml({
        orderNumber: order.order_number,
        carrier: 'Lalamove',
        trackingNumber: booking.lalamoveOrderId,
        trackingUrl: booking.shareLink,
      }),
    }).catch((err: unknown) => {
      console.error('Failed to send Lalamove tracking email:', err)
    })

    return shipment
  })

/** Manual status pull for a booked Lalamove shipment — there's no incoming
 *  Lalamove webhook wired up yet, so staff refresh on demand instead. */
export const refreshLalamoveStatus = createServerFn({ method: 'POST' })
  .validator(z.object({ orderId: z.string().uuid() }))
  .handler(async ({ data }): Promise<Shipment> => {
    await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: shipment, error } = await admin
      .from('shipments')
      .select('id, carrier, tracking_number, raw_payload')
      .eq('order_id', data.orderId)
      .single()
    if (error) throw error
    if (shipment.carrier !== 'lalamove' || !shipment.tracking_number) {
      throw new Error('This order has no Lalamove booking to refresh.')
    }

    const { status, raw } = await getLalamoveOrderStatus(
      shipment.tracking_number,
    )
    const nextStatus = mapLalamoveStatus(status)
    const now = new Date().toISOString()

    const { data: updated, error: updateError } = await admin
      .from('shipments')
      .update({
        status: nextStatus,
        raw_payload: {
          ...(shipment.raw_payload ?? {}),
          latestStatus: raw,
        },
        ...(nextStatus === 'delivered' ? { delivered_at: now } : {}),
      })
      .eq('id', shipment.id)
      .select('*')
      .single()
    if (updateError) throw updateError

    return updated
  })

/**
 * Signed upload URL for a shipment pickup photo — same direct-to-Storage
 * pattern as createStorefrontSectionUploadUrl (see that function's doc
 * comment for why: base64-through-createServerFn blows past Vercel's
 * request body cap).
 */
export const createShipmentPhotoUploadUrl = createServerFn({
  method: 'POST',
})
  .validator(z.object({ fileName: z.string() }))
  .handler(
    async ({
      data,
    }): Promise<{ path: string; token: string; publicUrl: string }> => {
      await requireStaff(MANAGE_ROLES)
      const admin = getSupabaseAdminClient()

      const extension = data.fileName.includes('.')
        ? data.fileName.split('.').pop()
        : 'jpg'
      const path = `${crypto.randomUUID()}.${extension}`

      const { data: signed, error } = await admin.storage
        .from('shipment-photos')
        .createSignedUploadUrl(path)
      if (error) throw error

      const { data: publicUrl } = admin.storage
        .from('shipment-photos')
        .getPublicUrl(path)

      return { path, token: signed.token, publicUrl: publicUrl.publicUrl }
    },
  )

/**
 * Staff photographs the package when the rider picks it up (Lalamove
 * orders) and uploads it here — saved on the shipment row and immediately
 * emailed to the customer as pickup confirmation, the same reassurance
 * role shipmentTrackingEmail already plays via a tracking number, just
 * with a photo instead.
 */
export const setShipmentPickupPhoto = createServerFn({ method: 'POST' })
  .validator(
    z.object({ orderId: z.string().uuid(), photoUrl: z.string().url() }),
  )
  .handler(async ({ data }): Promise<Shipment> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: order, error: orderError } = await admin
      .from('orders')
      .select('order_number, shipping_address, source')
      .eq('id', data.orderId)
      .single()
    if (orderError) throw orderError

    const { data: shipment, error } = await admin
      .from('shipments')
      .update({ pickup_photo_url: data.photoUrl })
      .eq('order_id', data.orderId)
      .select('*')
      .single()
    if (error) throw error

    await logStaffActivity(
      staff,
      'order.pickup_photo_upload',
      'shipments',
      shipment.id,
      { orderId: data.orderId },
    )

    // Same marketplace-relay-address exclusion as upsertShipment's tracking
    // email — TikTok/Shopee/Lazada customers get updates through the
    // platform app itself, not our email.
    if (
      order.source !== 'tiktok_shop' &&
      order.source !== 'shopee' &&
      order.source !== 'lazada'
    ) {
      const address = order.shipping_address as unknown as OrderShippingAddress
      void sendEmail({
        to: address.email,
        subject: pickupPhotoEmailSubject(order.order_number),
        from: withDisplayName(
          'Spades Official Orders',
          process.env.RESEND_FROM_EMAIL_ORDERS,
        ),
        html: pickupPhotoEmailHtml({
          orderNumber: order.order_number,
          photoUrl: data.photoUrl,
          trackingUrl: shipment.tracking_url,
        }),
      }).catch((err: unknown) => {
        console.error('Failed to send pickup photo email:', err)
      })
    }

    return shipment
  })

/**
 * Manual staff-triggered safety net, independent of whatever is making the
 * automated recovery paths unreliable (the cron-job.org-triggered
 * expire-unpaid-orders cron does this same live-recheck-and-mint for stale
 * reservations, and the Xendit webhook does it for fresh ones — see both
 * files' own comments). Confirmed live 2026-10-24/25: a customer's GCash
 * payment went through on Xendit's side but no order ever got created —
 * both the webhook and the cron had gone silent for hours. This button
 * exists so staff always have a way to recover a stuck reservation without
 * depending on either of those, triggered from an authenticated admin
 * session rather than a bearer secret this action never needs to know.
 *
 * Scoped to every non-released reservation with an invoice id (not just
 * ones old enough to be "stale") and never releases/expires anything on
 * its own — it only mints what Xendit confirms is actually paid, leaving
 * genuinely-unpaid reservations for the normal expiry cron to handle once
 * it's healthy again, same as leaving a customer's in-progress payment
 * alone.
 */
export const recheckPendingPayments = createServerFn({
  method: 'POST',
}).handler(
  async (): Promise<{
    checked: number
    recovered: { reservationId: string; orderNumber: string }[]
    failures: { reservationId: string; error: string }[]
  }> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: reservations, error } = await admin
      .from('checkout_reservations')
      .select('*')
      .is('released_at', null)
      .not('xendit_invoice_id', 'is', null)
    if (error) throw error

    const recovered: { reservationId: string; orderNumber: string }[] = []
    const failures: { reservationId: string; error: string }[] = []

    for (const reservation of reservations) {
      try {
        // Invoice or Payment Session — `paid` covers SETTLED too, same
        // check as expire-unpaid-orders.ts and the Xendit webhook itself.
        const liveInvoice = await getXenditPaymentStatus(
          reservation.xendit_invoice_id,
        )
        if (!liveInvoice.paid) continue
        const chargedCurrency =
          liveInvoice.currency && liveInvoice.currency !== 'PHP'
            ? liveInvoice.currency
            : null
        const order = await mintOrderFromReservation(admin, reservation, {
          provider: 'other',
          providerReference: liveInvoice.id,
          chargedCurrency,
          chargedAmountCents: chargedCurrency
            ? majorUnitsToCents(liveInvoice.amount, chargedCurrency)
            : null,
        })
        recovered.push({
          reservationId: reservation.id,
          orderNumber: order.orderNumber,
        })
      } catch (err) {
        failures.push({
          reservationId: reservation.id,
          error: getErrorMessage(err),
        })
      }
    }

    await logStaffActivity(
      staff,
      'orders.recheck_pending_payments',
      'checkout_reservations',
      null,
      {
        checked: reservations.length,
        recovered: recovered.length,
        // Recording the actual order numbers, not just a count — without
        // this, reconciling "which orders did this run actually create"
        // after the fact meant cross-referencing payment timestamps by
        // hand, which a reservation already consumed (idempotent retry,
        // see mintOrderFromReservation's own comment) makes ambiguous.
        orderNumbers: recovered.map((r) => r.orderNumber),
      },
    )

    return { checked: reservations.length, recovered, failures }
  },
)

/**
 * Manual resend of the standard order-confirmation email — for a customer
 * who says they paid but never got it (deliverability issue, typo'd
 * address since corrected, etc.), or to double-check after a
 * recheckPendingPayments recovery. Rebuilds the email from the order's own
 * persisted order_items/shipping_address rather than reservation data
 * (unlike mintOrderFromReservation, which only ever runs once at mint
 * time and has the reservation in hand) — this can be called for any
 * existing order, any time after the fact.
 */
export const resendOrderConfirmation = createServerFn({ method: 'POST' })
  .validator(z.object({ orderId: z.string().uuid() }))
  .handler(async ({ data }): Promise<{ email: string }> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { data: order, error: orderError } = await admin
      .from('orders')
      .select(
        'order_number, subtotal_cents, shipping_cents, discount_cents, total_cents, currency, shipping_address',
      )
      .eq('id', data.orderId)
      .single()
    if (orderError) throw orderError

    const { data: items, error: itemsError } = await admin
      .from('order_items')
      .select(
        'product_name_snapshot, variant_label_snapshot, quantity, line_total_cents, variant_id',
      )
      .eq('order_id', data.orderId)
    if (itemsError) throw itemsError

    const variantIds = Array.from(
      new Set(
        items
          .map((item) => item.variant_id)
          .filter((id): id is string => id !== null),
      ),
    )
    const { data: variants } =
      variantIds.length > 0
        ? await admin
            .from('product_variants')
            .select('id, product:products(images)')
            .in('id', variantIds)
        : { data: [] }
    const imageByVariantId = new Map(
      (variants ?? []).map((v) => [v.id, v.product.images[0] ?? null]),
    )

    const address = order.shipping_address as unknown as OrderShippingAddress

    const { sendEmail: sendEmailFn, inboundReplyToAddress: replyToFn } =
      await import('#/lib/email/resend')
    const { orderConfirmationEmailHtml, orderConfirmationEmailSubject } =
      await import('#/lib/email/templates/order-confirmation')

    await sendEmailFn({
      to: address.email,
      subject: orderConfirmationEmailSubject(order.order_number),
      from: withDisplayName(
        'Spades Official Orders',
        process.env.RESEND_FROM_EMAIL_ORDERS,
      ),
      html: orderConfirmationEmailHtml({
        orderNumber: order.order_number,
        items: items.map((item) => ({
          name: item.product_name_snapshot,
          variantLabel: item.variant_label_snapshot,
          quantity: item.quantity,
          imageUrl: item.variant_id
            ? (imageByVariantId.get(item.variant_id) ?? null)
            : null,
          lineTotalCents: item.line_total_cents,
        })),
        subtotalCents: order.subtotal_cents,
        shippingCents: order.shipping_cents,
        discountCents: order.discount_cents,
        totalCents: order.total_cents,
        currency: order.currency,
        trackingUrl: `${process.env.SITE_URL ?? ''}/track/${data.orderId}`,
      }),
      replyTo: replyToFn(data.orderId),
    })

    await logStaffActivity(
      staff,
      'order.resend_confirmation',
      'orders',
      data.orderId,
      { orderNumber: order.order_number, email: address.email },
    )

    return { email: address.email }
  })
