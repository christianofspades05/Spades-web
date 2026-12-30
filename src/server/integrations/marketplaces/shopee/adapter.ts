/**
 * Shopee implementation of the MarketplaceAdapter contract (see ../types.ts).
 * This is the only file that should ever need to change if Shopee's API
 * shape changes — the sync engine only calls the interface.
 *
 * Every endpoint path and payload field name below follows Shopee Open
 * Platform v2's publicly documented conventions, but — same caveat as
 * ./client.ts — hasn't been exercised against a live or sandbox shop yet.
 * Treat `mapOrderToInternalFormat` especially as a first draft: once real
 * order payloads start flowing through pullOrders, compare them against the
 * field names read here and adjust. The full raw payload is always kept
 * (orders.platform_order_data), so nothing is lost even if a normalized
 * field comes through wrong or empty in the meantime.
 *
 * Same caveat applies, more so, to listCategories/getCategoryAttributes/
 * createProduct/updateFulfillment: Shopee's Product/Logistics APIs are
 * considerably more involved than inventory/order sync (category-specific
 * attributes, a separate image upload step, and shipping requires first
 * querying get_shipping_parameter to know what a given order's logistics
 * channel actually requires before calling ship_order). Expect the first
 * real "Push to Shopee" attempt to surface a field-name or shape mismatch —
 * check the response body (surfaced via sync_logs) against Shopee's own API
 * reference and adjust.
 */
import sharp from 'sharp'
import type { OrderShippingAddress } from '#/lib/checkout/shipping-address'
import type { MarketplaceConnection } from '#/types/entities'
import type {
  CreatedMarketplaceProduct,
  ImportedFulfillmentStatus,
  MarketplaceAdapter,
  MarketplaceCategory,
  MarketplaceCategoryAttribute,
  MarketplaceFulfillmentUpdate,
  MarketplaceProductDetail,
  MarketplaceProductSummary,
  NewMarketplaceProduct,
  NormalizedOrder,
  NormalizedReturn,
  NormalizedReturnStatus,
  OAuthTokens,
} from '#/server/integrations/marketplaces/types'
import {
  buildAuthorizationUrl,
  callShopeeApi,
  callShopeeApiMultipart,
  exchangeAuthCode,
  refreshAccessToken,
} from './client'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** `external_shop_id` is nullable at the DB level (not every connection row necessarily has one yet), but every signed Shopee call requires it — this narrows both it and the access token to non-null in one place instead of repeating the check per method. */
function requireCredentials(connection: MarketplaceConnection): {
  accessToken: string
  shopId: string
} {
  if (!connection.access_token_encrypted || !connection.external_shop_id) {
    throw new Error('Shopee connection is missing its access token or shop id.')
  }
  return {
    accessToken: connection.access_token_encrypted,
    shopId: connection.external_shop_id,
  }
}

async function toOAuthTokens(
  shopId: string,
  token: Awaited<ReturnType<typeof exchangeAuthCode>>,
): Promise<OAuthTokens> {
  // Best-effort, same as TikTok: don't block the whole connect flow if the
  // shop-name lookup fails for some reason — save the connection without a
  // name rather than refusing to connect at all.
  let shopName: string | undefined
  try {
    const info = await callShopeeApi<{ shop_name?: string }>({
      method: 'GET',
      path: '/api/v2/shop/get_shop_info',
      accessToken: token.access_token,
      shopId,
    })
    shopName = info.shop_name
  } catch {
    shopName = undefined
  }

  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    tokenExpiresAt: new Date(Date.now() + token.expire_in * 1000).toISOString(),
    shopId,
    shopName,
  }
}

interface ShopeeRecipientAddress {
  name?: string
  phone?: string
  full_address?: string
  district?: string
  city?: string
  state?: string
  region?: string
  zipcode?: string
}

interface ShopeeOrderItem {
  item_id: number
  item_name?: string
  item_sku?: string
  model_id?: number
  model_name?: string
  model_sku?: string
  model_quantity_purchased?: number
  model_discounted_price?: number
  model_original_price?: number
}

/** One shipment within an order — Shopee splits fulfillment per package
 *  rather than per order, so a single order can have more than one. Only
 *  carries the carrier name and the package_number needed to look up its
 *  tracking number — get_order_detail never returns the tracking number
 *  itself, see fetchTrackingNumber below. */
interface ShopeePackage {
  package_number: string
  shipping_carrier?: string
}

interface ShopeeOrder {
  order_sn: string
  create_time: number
  buyer_username?: string
  recipient_address?: ShopeeRecipientAddress
  item_list?: ShopeeOrderItem[]
  total_amount?: number
  estimated_shipping_fee?: number
  actual_shipping_fee?: number
  order_status?: string
  package_list?: ShopeePackage[]
  /** Not part of Shopee's order-detail response at all — filled in by
   *  pullOrders after a separate get_tracking_number call, once
   *  package_list above gives it a package_number to ask about. */
  tracking_number?: string
  shipping_carrier?: string
  /** Also not part of get_order_detail — filled in by pullOrders after a
   *  separate get_escrow_detail call, see fetchOrderIncome. Only available
   *  once Shopee has actually calculated the order's payout (typically after
   *  it ships), so this stays undefined for a freshly-placed order. */
  order_income?: ShopeeOrderIncome
}

/** The subset of get_escrow_detail's ~150-field response this app cares
 *  about — the fees/tax Shopee deducts from the seller's payout. Field
 *  names confirmed live against a real production order's raw response
 *  (order_sn 260910NJ6J4EUS, 2026-09-10): commission_fee, service_fee,
 *  seller_transaction_fee, withholding_tax, and
 *  ads_escrow_top_up_fee_or_technical_support_fee all matched exactly what
 *  Shopee's own seller-center "Payment Information" panel showed for that
 *  order. */
interface ShopeeOrderIncome {
  escrow_amount?: number
  commission_fee?: number
  service_fee?: number
  seller_transaction_fee?: number
  withholding_tax?: number
  /** Shopee's "Ads Sales Top Up Fee" (a.k.a. Auto Top-up (Escrow)) — a
   *  percentage of the sale automatically converted into Shopee Ads credit
   *  and deducted straight from the payout, shown under "Seller
   *  Value-Added Services → Paid Ads" in Shopee's own invoice summary. Not
   *  a fixed platform commission — only present/nonzero for sellers who've
   *  opted into Auto Top-up. Confirmed live at ₱16 on order 260910NJ6J4EUS
   *  (2026-09-10), matching that order's "Ads Sales Top Up Fee" line in
   *  Shopee's seller center exactly. */
  ads_escrow_top_up_fee_or_technical_support_fee?: number
  /** What the buyer actually paid for shipping — confirmed against a real
   *  order to be the authoritative figure, unlike get_order_detail's
   *  actual_shipping_fee/estimated_shipping_fee (see the shippingCents doc
   *  comment in mapOrderToInternalFormat). Present regardless of COD or
   *  shipped status once escrow data exists at all. */
  buyer_paid_shipping_fee?: number
  /** Seller-funded discount only — distinct from the buyer_payment_info
   *  response's shopee_voucher, which is Shopee's own promo budget and
   *  must never be netted into our numbers (see NormalizedOrder.discountCents'
   *  doc comment). Confirmed 0 on a real order that had a ₱240
   *  Shopee-funded voucher and no seller-funded discount at all. */
  seller_discount?: number
  /** Shopee's own voucher subsidy — confirmed ₱240 on the same real order
   *  above (matches buyer_payment_info.shopee_voucher exactly). Never
   *  seller-funded, so this feeds platformDiscountCents, not discountCents. */
  voucher_from_shopee?: number
}

/** Every status except UNPAID/CANCELLED/IN_CANCEL/TO_RETURN represents a completed sale on Shopee's side. */
const UNPAID_LIKE_STATUSES = new Set(['UNPAID', 'CANCELLED', 'IN_CANCEL'])

/** Maps Shopee's own order status onto our shipment lifecycle — mirrors the
 * same granularity TikTok Shop's adapter provides (awaiting shipment vs.
 * awaiting courier collection vs. in transit) instead of a single binary
 * fulfilled/unfulfilled flag. */
const SHOPEE_STATUS_TO_FULFILLMENT = new Map<string, ImportedFulfillmentStatus>(
  [
    // Paid but stuck behind PH/BR's mandatory invoice-upload step (see
    // fetchPendingInvoiceOrderSns) — not literally "ready to ship" on
    // Shopee's side yet, but 'pending' is the closest status this app has
    // for "exists, paid, nothing to ship yet."
    ['INVOICE_PENDING', 'pending'],
    ['READY_TO_SHIP', 'pending'],
    ['PROCESSED', 'packed'],
    ['SHIPPED', 'in_transit'],
    ['TO_CONFIRM_RECEIVE', 'in_transit'],
    ['COMPLETED', 'delivered'],
  ],
)

/** Confirmed live (Dec 2026) against /api/v2/returns/get_return_list —
 *  only the fields this adapter reads. */
interface ShopeeReturn {
  return_sn?: string
  order_sn: string
  create_time?: number
  /** Last change on Shopee's side — the date a return reached ACCEPTED. */
  update_time?: number
  status?: string
  reason?: string
  text_reason?: string
  refund_amount?: number
  /** The buyer's return waybill (e.g. SPX "PH268214521714M"). */
  tracking_number?: string
  item?: { item_id: number; model_id?: number; amount?: number }[]
}

/**
 * Shopee return statuses as seen live (Dec 2026): REQUESTED → PROCESSING
 * (buyer shipping it back / seller reviewing) → ACCEPTED (refund done —
 * Shopee's finished state, reached ~5–7 days after the request), or
 * CANCELLED. JUDGING / SELLER_DISPUTE are disputes still open; CLOSED ends
 * without a refund. Unknown statuses stay 'requested'.
 */
export const SHOPEE_RETURN_STATUS_MAP = new Map<string, NormalizedReturnStatus>(
  [
    ['REQUESTED', 'requested'],
    ['PROCESSING', 'approved'],
    ['JUDGING', 'approved'],
    ['SELLER_DISPUTE', 'approved'],
    ['ACCEPTED', 'refunded'],
    ['REFUND_PAID', 'refunded'],
    ['CANCELLED', 'rejected'],
    ['CLOSED', 'rejected'],
  ],
)

interface ShopeeCategoryNode {
  category_id: number
  parent_category_id: number
  original_category_name: string
  display_category_name?: string
  has_children: boolean
}

interface ShopeeAttributeValue {
  value_id: number
  name: string
}

interface ShopeeAttributeNode {
  attribute_id: number
  name: string
  mandatory: boolean
  attribute_value_list?: ShopeeAttributeValue[]
}

// media_space/upload_image rejects anything else with a generic
// "image is invalid or not supported" — confirmed live against a product
// whose image list included a shared WebP size-chart graphic. Staff can
// upload any image type a browser accepts (resizeImageFile on the client
// only ever re-encodes to JPEG/PNG, and leaves everything else, e.g. WebP
// or HEIC from a phone, untouched when it's already under the resize
// threshold), so this adapter can't assume every stored product image is
// already Shopee-safe.
const SHOPEE_SUPPORTED_IMAGE_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/png',
])

/** Downloads one of our own hosted product images and re-uploads it through Shopee's Media Space API, returning the `image_id` Shopee expects in a product's image list. */
async function uploadProductImage(
  accessToken: string,
  shopId: string,
  imageUrl: string,
): Promise<string> {
  const res = await fetch(imageUrl)
  if (!res.ok) {
    throw new Error(`Failed to download image for Shopee upload: ${imageUrl}`)
  }
  let buffer = Buffer.from(await res.arrayBuffer())
  let contentType = res.headers.get('content-type') ?? 'image/jpeg'

  if (!SHOPEE_SUPPORTED_IMAGE_CONTENT_TYPES.has(contentType)) {
    try {
      buffer = await sharp(buffer).jpeg({ quality: 90 }).toBuffer()
      contentType = 'image/jpeg'
    } catch (err) {
      throw new Error(
        `Image at ${imageUrl} is a format Shopee doesn't accept (${contentType}) and couldn't be converted: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  // Confirmed live: this endpoint rejects a JSON body ("form not found in
  // request : multipart form not found in request") — it needs an actual
  // multipart/form-data upload, unlike every other Shopee POST endpoint
  // this adapter calls.
  const { image_info } = await callShopeeApiMultipart<{
    image_info: { image_id: string }
  }>({
    path: '/api/v2/media_space/upload_image',
    accessToken,
    shopId,
    fieldName: 'image',
    fileName: 'image.jpg',
    contentType,
    fileBuffer: buffer,
  })
  return image_info.image_id
}

/** Shopee's get_order_detail never returns the tracking number itself
 *  (only shipping_carrier + a package_number, via package_list) — this is
 *  the dedicated logistics lookup that does. Best-effort: a package can
 *  exist before a tracking number is assigned (no label printed yet, or a
 *  self-arranged shipment Shopee never tracks), so a failure or empty
 *  response here just means "no tracking number yet," not a broken sync —
 *  it must never fail the whole order import over one package's lookup. */
async function fetchTrackingNumber(
  accessToken: string,
  shopId: string,
  orderSn: string,
  packageNumber: string,
): Promise<string | null> {
  try {
    const result = await callShopeeApi<{ tracking_number?: string }>({
      method: 'GET',
      path: '/api/v2/logistics/get_tracking_number',
      accessToken,
      shopId,
      query: { order_sn: orderSn, package_number: packageNumber },
    })
    return result.tracking_number ?? null
  } catch {
    return null
  }
}

/**
 * PH/BR-only Shopee sellers must upload a tax invoice for an order before it
 * can proceed past checkout — while that's outstanding, Shopee holds the
 * order in order_status 'INVOICE_PENDING', a status get_order_list's normal
 * time-window query never returns (confirmed real live case: a customer's
 * SPayLater payment completed on their end, but the order never appeared in
 * this app at all, sync_logs showing zero errors — the order simply never
 * came back from get_order_list in the first place, any time window). This
 * is the dedicated endpoint Shopee provides specifically to surface these
 * otherwise-invisible orders. UNVERIFIED against a live INVOICE_PENDING
 * order yet (same caveat as this file's other first-draft endpoints) — if
 * the field name or path turns out wrong, check sync_logs' raw response and
 * adjust; must never fail the whole order pull over this one lookup.
 */
const PENDING_INVOICE_TIMEOUT_MS = 8_000
/** Whole-lookup budget, not per request. Measured live (Nov 2026): this
 *  lookup took ~51s every run while each individual request stayed under
 *  the per-request timeout — the cursor loop kept paging (Shopee kept
 *  answering `more: true`), so it's bounded by pages, by a repeated
 *  cursor, and by total time. */
const PENDING_INVOICE_BUDGET_MS = 8_000
const PENDING_INVOICE_MAX_PAGES = 5

async function fetchPendingInvoiceOrderSns(
  accessToken: string,
  shopId: string,
): Promise<string[]> {
  const orderSns: string[] = []
  let cursor = ''
  const deadline = Date.now() + PENDING_INVOICE_BUDGET_MS
  const seenCursors = new Set<string>()
  let pages = 0
  try {
    do {
      pages += 1
      const page = await callShopeeApi<{
        order_sn_list?: string[]
        more: boolean
        next_cursor: string
      }>({
        method: 'GET',
        path: '/api/v2/order/get_pending_buyer_invoice_order_list',
        accessToken,
        shopId,
        query: { page_size: '100', cursor },
        // Best-effort lookup (see above) — never worth holding the whole
        // order pull open for. A slow response here just means these
        // orders are picked up on a later run.
        timeoutMs: PENDING_INVOICE_TIMEOUT_MS,
      })
      orderSns.push(...(page.order_sn_list ?? []))
      const next = page.more ? page.next_cursor : ''
      // Stop paging on a cursor we've already requested (Shopee handing
      // back the same page forever), after a few pages, or once the time
      // budget is spent — the rest is picked up on a later run.
      if (
        !next ||
        seenCursors.has(next) ||
        pages >= PENDING_INVOICE_MAX_PAGES ||
        Date.now() >= deadline
      ) {
        if (next) {
          console.warn(
            `[shopee pendingInvoice] stopped paging: ${JSON.stringify({ pages, repeatedCursor: seenCursors.has(next), found: orderSns.length })}`,
          )
        }
        break
      }
      seenCursors.add(next)
      cursor = next
    } while (cursor)
  } catch {
    // Not every shop/region has invoice-pending orders (or this endpoint at
    // all) — same as fetchTrackingNumber/fetchOrderIncome, a failure here
    // just means these orders stay undiscovered this run, not a broken sync.
  }
  return orderSns
}

/** Shopee's fee/tax breakdown for an order, via the separate Escrow Detail
 *  API (get_order_detail never returns this) — best-effort, same reasoning
 *  as fetchTrackingNumber: not every order has this calculated yet (e.g. one
 *  that hasn't shipped), so a failure or empty response just means "no fee
 *  breakdown yet," not a broken sync. Must never fail the whole order
 *  import over one order's lookup. */
async function fetchOrderIncome(
  accessToken: string,
  shopId: string,
  orderSn: string,
): Promise<ShopeeOrderIncome | null> {
  try {
    const result = await callShopeeApi<{ order_income?: ShopeeOrderIncome }>({
      method: 'GET',
      path: '/api/v2/payment/get_escrow_detail',
      accessToken,
      shopId,
      query: { order_sn: orderSn },
    })
    return result.order_income ?? null
  } catch {
    return null
  }
}

/** Each amount is cents-rounded independently (rather than deriving one
 *  from the others) since Shopee's fee fields aren't guaranteed to sum
 *  exactly to a whole-peso figure. Shared by mapOrderToInternalFormat (a
 *  brand-new order's first fetch) and refreshPlatformFees below (an
 *  existing order's later re-fetch) so both read this exact same set of
 *  fields the exact same way. */
function mapIncomeToPlatformFees(
  income: ShopeeOrderIncome | null | undefined,
): { label: string; amountCents: number }[] | undefined {
  if (!income) return undefined
  return (
    [
      ['Commission fee', income.commission_fee],
      ['Service fee', income.service_fee],
      ['Transaction fee', income.seller_transaction_fee],
      ['Withholding tax', income.withholding_tax],
      [
        'Ads sales top up fee',
        income.ads_escrow_top_up_fee_or_technical_support_fee,
      ],
    ] as const
  ).flatMap(([label, amount]) =>
    amount ? [{ label, amountCents: Math.round(amount * 100) }] : [],
  )
}

/** The highest price Shopee accepts on a listing that has Shopee Self
 *  Pick-up enabled — observed live: ₱1,976.40 was accepted, ₱2,058.75
 *  rejected, so ₱2,000 is the cap prices fall back to (see updatePrice). */
export const SHOPEE_SELF_PICKUP_MAX_PRICE_CENTS = 200_000

function isSelfPickupMaxPriceError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return (
    message.includes('max price of the product is over max limit') &&
    message.includes('Self Pick-up')
  )
}

export const shopeeAdapter: MarketplaceAdapter = {
  marketplace: 'shopee',

  getAuthorizationUrl(state) {
    return buildAuthorizationUrl(state)
  },

  async exchangeCodeForTokens(code, shopId) {
    if (!shopId) {
      throw new Error(
        "Shopee token exchange requires shopId (from the callback redirect's shop_id query param).",
      )
    }
    const token = await exchangeAuthCode(code, shopId)
    return toOAuthTokens(shopId, token)
  },

  async refreshTokens(refreshToken, shopId) {
    if (!shopId) {
      throw new Error(
        'Shopee token refresh requires shopId (connection.external_shop_id).',
      )
    }
    const token = await refreshAccessToken(refreshToken, shopId)
    return toOAuthTokens(shopId, token)
  },

  /** Shopee's stock endpoint is keyed by item_id + (optional) model_id — quantity for a product with no variations is set directly on the item, but every product in this app has at least one variant row, so model_id is always sent. */
  async pushInventory(
    connection: MarketplaceConnection,
    externalProductId: string,
    externalVariantId: string,
    quantity: number,
  ) {
    const { accessToken, shopId } = requireCredentials(connection)
    await callShopeeApi({
      method: 'POST',
      path: '/api/v2/product/update_stock',
      accessToken,
      shopId,
      body: {
        item_id: Number(externalProductId),
        stock_list: [
          {
            model_id: Number(externalVariantId),
            seller_stock: [{ stock: quantity }],
          },
        ],
      },
    })
  },

  /** Same item_id + model_id keying as pushInventory above.
   *
   *  A listing with Shopee Self Pick-up switched on can't be priced above
   *  that channel's maximum — Shopee rejects the whole update with "The max
   *  price of the product is over max limit. Channel detail: Shopee Self
   *  Pick-up" (seen live Nov 2026 when the Shopee markup went 20% -> 25%
   *  and ₱1,647 hoodies became ₱2,058.75). When that happens, retry the
   *  same model once at SHOPEE_SELF_PICKUP_MAX_PRICE_CENTS, so the listing
   *  still gets the highest price its delivery options allow instead of
   *  staying stuck on the old one. Listings without Self Pick-up never hit
   *  this and get the full marked-up price. */
  async updatePrice(
    connection: MarketplaceConnection,
    externalProductId: string,
    externalVariantId: string,
    priceCents: number,
  ) {
    const { accessToken, shopId } = requireCredentials(connection)
    const push = (cents: number) =>
      callShopeeApi({
        method: 'POST',
        path: '/api/v2/product/update_price',
        accessToken,
        shopId,
        body: {
          item_id: Number(externalProductId),
          price_list: [
            {
              model_id: Number(externalVariantId),
              original_price: cents / 100,
            },
          ],
        },
      })
    try {
      await push(priceCents)
    } catch (err) {
      if (
        priceCents > SHOPEE_SELF_PICKUP_MAX_PRICE_CENTS &&
        isSelfPickupMaxPriceError(err)
      ) {
        await push(SHOPEE_SELF_PICKUP_MAX_PRICE_CENTS)
        return
      }
      throw err
    }
  },

  async pullOrders(
    connection: MarketplaceConnection,
    since: Date,
    options?: {
      filterExistingExternalOrderIds?: (ids: string[]) => Promise<Set<string>>
    },
  ) {
    const { accessToken, shopId } = requireCredentials(connection)
    const sinceSeconds = Math.floor(since.getTime() / 1000)
    const nowSeconds = Math.floor(Date.now() / 1000)

    // get_order_list rejects any time_from/time_to span over 15 days
    // ("order.order_list_invalid_time") — fine for the routine cron's short
    // lookback, but a wider admin-triggered backfill (e.g. a 30-day recheck
    // for stale cancellations) needs the range split into sub-15-day
    // windows and queried one at a time.
    const MAX_WINDOW_SECONDS = 14 * 24 * 60 * 60
    const orderSns = new Set<string>()
    // Per-step timings, logged once per pull — the 5-minute cron's Shopee
    // pull was taking ~58s even with nothing to import, so cron-job.org
    // (30s limit) marked every run "Failed (timeout)". These show which
    // call is the slow one in Vercel's runtime logs.
    const startedAt = Date.now()
    const timings = { listMs: 0, pendingInvoiceMs: 0, detailMs: 0 }
    const logTimings = (orderCount: number) =>
      console.log(
        `[shopee pullOrders] ${JSON.stringify({ ...timings, totalMs: Date.now() - startedAt, orders: orderCount })}`,
      )
    for (
      let windowStart = sinceSeconds;
      windowStart < nowSeconds;
      windowStart += MAX_WINDOW_SECONDS
    ) {
      const windowEnd = Math.min(windowStart + MAX_WINDOW_SECONDS, nowSeconds)
      let cursor = ''
      do {
        const page = await callShopeeApi<{
          // Confirmed via a real empty-shop response: Shopee omits this
          // field entirely (rather than returning `[]`) when there's
          // nothing to list — every array field below has the same caveat.
          order_list?: { order_sn: string }[]
          more: boolean
          next_cursor: string
        }>({
          method: 'GET',
          path: '/api/v2/order/get_order_list',
          accessToken,
          shopId,
          query: {
            time_range_field: 'update_time',
            time_from: windowStart.toString(),
            time_to: windowEnd.toString(),
            page_size: '50',
            cursor,
          },
        })
        for (const o of page.order_list ?? []) orderSns.add(o.order_sn)
        cursor = page.more ? page.next_cursor : ''
      } while (cursor)
    }

    timings.listMs = Date.now() - startedAt

    // Not time-windowed like get_order_list above — this lists whatever is
    // currently stuck awaiting an invoice upload, regardless of how old it
    // is, so it's checked every run rather than only within `since`. See
    // fetchPendingInvoiceOrderSns' own comment for why this call exists.
    const pendingStartedAt = Date.now()
    for (const orderSn of await fetchPendingInvoiceOrderSns(
      accessToken,
      shopId,
    )) {
      orderSns.add(orderSn)
    }
    timings.pendingInvoiceMs = Date.now() - pendingStartedAt

    if (orderSns.size === 0) {
      logTimings(0)
      return []
    }

    // get_order_detail caps out at 50 order_sn per call.
    const orderSnList = Array.from(orderSns)

    // One batched lookup (not one per order_sn) for which of these are
    // already imported — see fetchOrderIncome's call below for why this
    // matters. Resolves to an empty Set if the caller doesn't supply the
    // option at all (reproducing the exact pre-existing behavior of
    // fetching income for every order) or if the lookup itself throws —
    // sync-engine.ts's implementation already catches its own errors and
    // resolves to an empty Set, but this is defended here too, since an
    // empty Set is always the correctness-safe fallback (fetch income for
    // everyone, same as before this optimization existed) regardless of
    // what supplies the callback.
    let existingExternalOrderIds: Set<string>
    try {
      existingExternalOrderIds =
        (await options?.filterExistingExternalOrderIds?.(orderSnList)) ??
        new Set<string>()
    } catch {
      existingExternalOrderIds = new Set<string>()
    }

    const detailStartedAt = Date.now()
    const orders: Record<string, unknown>[] = []
    for (let i = 0; i < orderSnList.length; i += 50) {
      const batch = orderSnList.slice(i, i + 50)
      // Without response_optional_fields, Shopee's get_order_detail only
      // returns a thin base shape (order_sn, order_status, timestamps,
      // cancel-eligibility flags) — item_list/payment/shipping/buyer info
      // are opt-in per field group. Confirmed live: every Shopee order
      // synced before this field was added has an empty payload (see the
      // ShopeeOrder fields this file reads from mapOrderToInternalFormat).
      const { order_list } = await callShopeeApi<{
        order_list?: ShopeeOrder[]
      }>({
        method: 'GET',
        path: '/api/v2/order/get_order_detail',
        accessToken,
        shopId,
        query: {
          order_sn_list: batch.join(','),
          response_optional_fields:
            'item_list,total_amount,estimated_shipping_fee,actual_shipping_fee,recipient_address,buyer_username,order_status,package_list',
        },
      })

      // One extra call per package to resolve its actual tracking number
      // (see fetchTrackingNumber) — sequential, not Promise.all'd, to stay
      // conservative on Shopee's rate limits. Only orders that already have
      // a package (i.e. a shipping label exists) make this call at all, so
      // this stays cheap for the common case of a sync window mostly full
      // of unpaid/unshipped orders.
      for (const order of order_list ?? []) {
        const firstPackage = order.package_list?.[0]
        if (!firstPackage?.package_number) continue
        order.shipping_carrier = firstPackage.shipping_carrier
        order.tracking_number =
          (await fetchTrackingNumber(
            accessToken,
            shopId,
            order.order_sn,
            firstPackage.package_number,
          )) ?? undefined
      }

      // Same one-call-per-order approach for the fee/tax breakdown Shopee
      // deducts from the payout (see fetchOrderIncome) — only needed for a
      // brand-new order (sync-engine.ts's importOrder reads platformFees/
      // shippingCents/discountCents/platformDiscountCents, all derived from
      // this, only while inserting; its existing-order branch never reads
      // any of them). Skipped for an order already known to exist, since
      // that response would just be discarded — this is exactly the
      // lookback window's overlap (an order's update_time can stay inside
      // it for ~3 consecutive 5-minute polls), so this was previously
      // re-fetched and thrown away on every one of those extra polls.
      for (const order of order_list ?? []) {
        if (existingExternalOrderIds.has(order.order_sn)) continue
        order.order_income =
          (await fetchOrderIncome(accessToken, shopId, order.order_sn)) ??
          undefined
      }

      orders.push(
        ...((order_list ?? []) as unknown as Record<string, unknown>[]),
      )
    }
    timings.detailMs = Date.now() - detailStartedAt
    logTimings(orders.length)
    return orders
  },

  mapOrderToInternalFormat(platformOrderData): NormalizedOrder {
    const order = platformOrderData as unknown as ShopeeOrder
    const address = order.recipient_address ?? {}

    const shippingAddress: OrderShippingAddress = {
      email: '', // Shopee doesn't expose buyer email to sellers.
      recipientName: address.name ?? 'Shopee customer',
      phone: address.phone ?? '',
      region: address.region ?? address.state ?? '',
      province: address.state ?? '',
      city: address.city ?? '',
      barangay: address.district ?? '',
      postalCode: address.zipcode ?? null,
      addressLine1: address.full_address ?? '',
      addressLine2: null,
      landmark: null,
    }

    const items = (order.item_list ?? []).map((item) => ({
      externalVariantId: String(item.model_id ?? item.item_id),
      externalSku: item.model_sku ?? item.item_sku ?? null,
      productName: item.item_name ?? 'Shopee product',
      variantLabel: item.model_name ?? null,
      quantity: item.model_quantity_purchased ?? 1,
      unitPriceCents: Math.round(
        (item.model_discounted_price ?? item.model_original_price ?? 0) * 100,
      ),
    }))

    const totalCents = Math.round((order.total_amount ?? 0) * 100)
    const income = order.order_income

    // Escrow's buyer_paid_shipping_fee is Shopee's own authoritative "what
    // the buyer actually paid for shipping" figure — confirmed against a
    // real COD order where get_order_detail's actual_shipping_fee/
    // estimated_shipping_fee fields didn't reconcile against the order
    // total at all (a COD/non-COD split turned out not to be the real
    // issue). Falls back to those Order Detail fields only for an order
    // synced before Shopee has escrow data ready yet; actual_shipping_fee
    // comes back as 0 (not null/undefined) until the order ships, hence
    // `||` rather than `??` in that fallback.
    const shippingCents =
      income?.buyer_paid_shipping_fee != null
        ? Math.round(income.buyer_paid_shipping_fee * 100)
        : Math.round(
            (order.actual_shipping_fee || order.estimated_shipping_fee || 0) *
              100,
          )

    // Pre-discount item total, from each line's original (not discounted)
    // price — matches how NormalizedOrder.subtotalCents is defined
    // elsewhere (see its doc comment).
    const itemAmountCents = Math.round(
      (order.item_list ?? []).reduce(
        (sum, item) =>
          sum +
          (item.model_original_price ?? item.model_discounted_price ?? 0) *
            (item.model_quantity_purchased ?? 1),
        0,
      ) * 100,
    )
    // Seller-funded discount only, read directly from escrow's
    // seller_discount field — never inferred by subtracting totals, which
    // used to conflate Shopee's own voucher subsidy (buyer_payment_info's
    // shopee_voucher, confirmed ₱240 on a real order with 0 seller
    // discount) and shippingCents bugs into one wrong number. Defaults to 0
    // (not a subtraction-based guess) before escrow data is ready — matches
    // the seller-discount-only rule already used for TikTok.
    const discountCents =
      income?.seller_discount != null
        ? Math.round(income.seller_discount * 100)
        : 0
    // Shopee's own voucher subsidy, read directly from escrow — not
    // inferred by subtracting totals. Explains the gap between
    // subtotalCents + shippingCents and totalCents on orders where Shopee
    // funded part of the buyer's price cut (see NormalizedOrder.
    // platformDiscountCents' doc comment).
    const platformDiscountCents =
      income?.voucher_from_shopee != null
        ? Math.round(income.voucher_from_shopee * 100)
        : undefined
    const fulfillmentStatus = order.order_status
      ? SHOPEE_STATUS_TO_FULFILLMENT.get(order.order_status)
      : undefined

    // Only present once Shopee has actually calculated the payout (see
    // fetchOrderIncome) — omitted (rather than a zeroed-out breakdown) for a
    // freshly-placed order so the UI can tell "no fees yet" apart from
    // "zero fees charged."
    const platformFees = mapIncomeToPlatformFees(income)

    return {
      externalOrderId: order.order_sn,
      placedAt: new Date(order.create_time * 1000).toISOString(),
      shippingAddress,
      items,
      subtotalCents: itemAmountCents || totalCents - shippingCents,
      discountCents,
      shippingCents,
      totalCents,
      platformFees,
      platformDiscountCents,
      isPaid: !UNPAID_LIKE_STATUSES.has(order.order_status ?? ''),
      // IN_CANCEL is a cancellation still in progress on Shopee's side (not
      // guaranteed to finish that way) — only a finalized CANCELLED is
      // mirrored onto our own orders.status.
      isCancelled: order.order_status === 'CANCELLED',
      // Shopee's raw order payload hasn't been checked against a real
      // cancelled order yet (no live example in this shop) — left null
      // rather than guessing a field name that might silently be wrong.
      cancellationDetail: null,
      fulfillmentInfo: fulfillmentStatus
        ? {
            status: fulfillmentStatus,
            carrier: order.shipping_carrier ?? null,
            trackingNumber: order.tracking_number ?? null,
          }
        : null,
    }
  },

  async refreshPlatformFees(connection, externalOrderId) {
    const { accessToken, shopId } = requireCredentials(connection)
    const income = await fetchOrderIncome(accessToken, shopId, externalOrderId)
    return mapIncomeToPlatformFees(income) ?? null
  },

  /**
   * UNVERIFIED — Shopee's Returns API (get_return_list) is confirmed
   * reachable (a live call against this shop returned a clean 200 with
   * `{ more: false, return: [] }`), but the shop has had zero actual
   * returns, so the shape of a populated `return` array entry has never
   * been seen. The field names and return_status values below are a
   * best-effort guess based on this codebase's other verified Shopee
   * endpoints' naming conventions (order_sn, item_id/model_id, create_time)
   * — check sync_logs's `pull_returns`/`import_return` entries against the
   * first real Shopee return and correct field names here if they're wrong,
   * the same way tiktok-shop/adapter.ts's order fields were corrected after
   * this shop's first real orders came through.
   */
  async pullReturns(connection, since) {
    const { accessToken, shopId } = requireCredentials(connection)
    const sinceSeconds = Math.floor(since.getTime() / 1000)
    const nowSeconds = Math.floor(Date.now() / 1000)

    // Assumed to share get_order_list's confirmed 15-day max window — not
    // verified for this endpoint specifically, but matching that limit is
    // the safe default (a real gap would surface immediately as a clear
    // "invalid time range" API error, not silently wrong data).
    const MAX_WINDOW_SECONDS = 14 * 24 * 60 * 60
    const returns: Record<string, unknown>[] = []
    for (
      let windowStart = sinceSeconds;
      windowStart < nowSeconds;
      windowStart += MAX_WINDOW_SECONDS
    ) {
      const windowEnd = Math.min(windowStart + MAX_WINDOW_SECONDS, nowSeconds)
      let pageNo = 0
      let more = true
      while (more) {
        const page = await callShopeeApi<{
          return?: ShopeeReturn[]
          more: boolean
        }>({
          method: 'GET',
          path: '/api/v2/returns/get_return_list',
          accessToken,
          shopId,
          query: {
            page_size: '50',
            page_no: pageNo.toString(),
            // By last change, not creation: a return completes days after
            // it's requested, and the sync must see that change (confirmed
            // live, Dec 2026: Shopee filters on update_time exactly).
            update_time_from: windowStart.toString(),
            update_time_to: windowEnd.toString(),
          },
        })
        returns.push(
          ...((page.return ?? []) as unknown as Record<string, unknown>[]),
        )
        more = page.more
        pageNo += 1
      }
    }
    return returns
  },

  mapReturnToInternalFormat(platformReturnData): NormalizedReturn[] {
    const ret = platformReturnData as unknown as ShopeeReturn
    const status = SHOPEE_RETURN_STATUS_MAP.get(ret.status ?? '') ?? 'requested'
    const requestedAt = new Date((ret.create_time ?? 0) * 1000).toISOString()
    const refundAmountCents = ret.refund_amount
      ? Math.round(ret.refund_amount * 100)
      : null
    const reason = ret.reason ?? 'Not specified'
    const final = status === 'refunded' || status === 'rejected'
    const resolvedAt =
      final && ret.update_time
        ? new Date(ret.update_time * 1000).toISOString()
        : null
    const returnTrackingNumber = ret.tracking_number?.trim() || null

    return (ret.item ?? []).map((item) => ({
      externalReturnId: `${ret.return_sn}:${item.item_id}${item.model_id ? `:${item.model_id}` : ''}`,
      externalOrderId: ret.order_sn,
      externalVariantId: String(item.model_id ?? item.item_id),
      quantity: item.amount ?? 1,
      status,
      reason,
      refundAmountCents,
      requestedAt,
      resolvedAt,
      returnTrackingNumber,
      returnCarrier: null,
    }))
  },

  async listCategories(
    connection: MarketplaceConnection,
    query: string,
  ): Promise<MarketplaceCategory[]> {
    const { accessToken, shopId } = requireCredentials(connection)
    // Shopee's category list has no keyword-search parameter — it returns
    // the whole tree, so filtering by `query` happens client-side here. For
    // a large tree this may want caching; left as a follow-up if it's slow.
    const { category_list } = await callShopeeApi<{
      category_list?: ShopeeCategoryNode[]
    }>({
      method: 'GET',
      path: '/api/v2/product/get_category',
      accessToken,
      shopId,
    })
    const normalized = query.trim().toLowerCase()
    return (category_list ?? [])
      .filter((c) => !c.has_children)
      .filter((c) =>
        normalized
          ? (c.display_category_name ?? c.original_category_name)
              .toLowerCase()
              .includes(normalized)
          : true,
      )
      .map((c) => ({
        id: String(c.category_id),
        name: c.display_category_name ?? c.original_category_name,
        isLeaf: true,
      }))
  },

  async getCategoryAttributes(
    connection: MarketplaceConnection,
    categoryId: string,
  ): Promise<MarketplaceCategoryAttribute[]> {
    const { accessToken, shopId } = requireCredentials(connection)
    // Confirmed live against a real shop: /api/v2/product/get_attributes
    // (the old endpoint this used to call) is retired — Shopee returns
    // {"error":"api_suspended","message":"...currently offline..."} for
    // it. get_attribute_tree is the replacement: takes category_id_list
    // (a plain string, not JSON-array syntax — `[123]` fails with a
    // strconv parse error) and nests the attribute array under
    // response.list[0].attribute_tree instead of a top-level
    // attribute_list, with `name`/`mandatory` instead of
    // original_attribute_name/is_mandatory.
    const { list } = await callShopeeApi<{
      list?: { category_id: number; attribute_tree?: ShopeeAttributeNode[] }[]
    }>({
      method: 'GET',
      path: '/api/v2/product/get_attribute_tree',
      accessToken,
      shopId,
      query: { category_id_list: categoryId },
    })
    const attributeTree = list?.[0]?.attribute_tree ?? []
    return attributeTree.map((a) => ({
      id: String(a.attribute_id),
      name: a.name,
      required: a.mandatory,
      values: a.attribute_value_list?.length
        ? a.attribute_value_list.map((v) => ({
            id: String(v.value_id),
            name: v.name,
          }))
        : null,
    }))
  },

  async createProduct(
    connection: MarketplaceConnection,
    input: NewMarketplaceProduct,
  ): Promise<CreatedMarketplaceProduct> {
    const { accessToken, shopId } = requireCredentials(connection)

    const imageIds = await Promise.all(
      input.images.map((url) => uploadProductImage(accessToken, shopId, url)),
    )

    // Confirmed live against a real community SDK's type definitions
    // (congminh1254/shopee-sdk) after add_item kept rejecting seller_stock
    // no matter how it was reshaped: add_item's real schema has no
    // tier_variation/model field at all for a multi-variant item. Shopee
    // splits this into two calls — add_item creates the bare item (needs
    // its own placeholder original_price/weight/dimension/logistic_info,
    // even though a multi-variant item's real prices/stock live on its
    // models instead), then init_tier_variation creates the actual
    // variants with their real price/sku/stock.
    const logisticChannels = await callShopeeApi<{
      logistics_channel_list?: {
        logistics_channel_id: number
        logistics_channel_name: string
        enabled: boolean
      }[]
    }>({
      method: 'GET',
      path: '/api/v2/logistics/get_channel_list',
      accessToken,
      shopId,
    })
    const logisticInfo = (logisticChannels.logistics_channel_list ?? [])
      .filter((c) => c.enabled)
      .map((c) => ({
        logistic_id: c.logistics_channel_id,
        logistic_name: c.logistics_channel_name,
        enabled: true,
        is_free: false,
      }))

    const lowestPriceCents = Math.min(
      ...input.variants.map((v) => v.priceCents),
    )
    const totalStock = input.variants.reduce(
      (sum, v) => sum + v.quantityAvailable,
      0,
    )

    // Some categories (fashion in particular) make add_item hard-fail with
    // "Size Chart is required for selected category" — item_status: UNLIST
    // does NOT bypass this, it's a business-rule validation Shopee runs
    // before the draft item can even be created. Confirmed live that this
    // shop's fashion categories (e.g. 100352/100400/100109) all share the
    // same single size_chart_id (702661978), so this attaches whatever
    // template get_size_chart_list returns for the category rather than
    // asking staff to fill one in per product — it's still just a
    // placeholder they can replace from Shopee's own dashboard afterward.
    const sizeChartList = await callShopeeApi<{
      size_chart_list?: { size_chart_id: number }[]
    }>({
      method: 'GET',
      path: '/api/v2/product/get_size_chart_list',
      accessToken,
      shopId,
      query: { category_id: input.categoryId, page_size: '1' },
    }).catch(() => ({ size_chart_list: [] }))
    const sizeChartId = sizeChartList.size_chart_list?.[0]?.size_chart_id

    const addItemResponse = await callShopeeApi<{ item_id: number }>({
      method: 'POST',
      path: '/api/v2/product/add_item',
      accessToken,
      shopId,
      body: {
        category_id: Number(input.categoryId),
        item_name: input.name,
        description: input.description,
        image: { image_id_list: imageIds },
        // Pushed products are meant to be reviewed and finished by hand
        // (size chart, category-specific requirements this adapter can't
        // fill in automatically) before actually going live — UNLIST
        // creates the listing without publishing it, same intent as
        // TikTok's save_mode: "AS_DRAFT" below.
        item_status: 'UNLIST',
        // Confirmed live: add_item rejects the request outright without a
        // brand ("Brand information required"). brand_id 0/"NoBrand" is
        // Shopee's own reserved "No Brand" entry (present in every
        // category's get_brand_list response) — this store doesn't sell
        // branded third-party goods, so every listing uses it.
        brand: { brand_id: 0, original_brand_name: 'NoBrand' },
        attribute_list: input.attributeValues.map((a) => ({
          attribute_id: Number(a.attributeId),
          attribute_value_list: a.valueId
            ? [{ value_id: Number(a.valueId) }]
            : [{ original_value_name: a.value ?? '' }],
        })),
        // Placeholder — overwritten per-variant by init_tier_variation's
        // own model[].original_price/seller_stock right after this call.
        original_price: lowestPriceCents / 100,
        seller_stock: [{ location_id: 'PHZ', stock: totalStock }],
        // No real product weight/dimensions are tracked yet — these are
        // small placeholders (Shopee requires *something*), matching the
        // 10x10x10cm default already used for the Shopify-side package
        // dimensions setting this app is replacing.
        weight: 0.3,
        dimension: {
          package_length: 10,
          package_width: 10,
          package_height: 10,
        },
        logistic_info: logisticInfo,
        ...(sizeChartId
          ? { size_chart_info: { size_chart_id: sizeChartId } }
          : {}),
      },
    })
    const itemId = addItemResponse.item_id

    try {
      // add_item's just-created item isn't always immediately visible to
      // init_tier_variation — confirmed live, Shopee itself returns
      // product.error_busi / "The item is still being created. Please wait
      // 5 seconds before creating variation." on the first attempt, every
      // time, for a freshly added item. Retrying with backoff on that
      // specific error (never on anything else) instead of failing straight
      // to the delete_item cleanup below.
      const INIT_TIER_VARIATION_RETRY_DELAYS_MS = [3000, 6000, 10000]
      for (let attempt = 0; ; attempt++) {
        try {
          await callShopeeApi({
            method: 'POST',
            path: '/api/v2/product/init_tier_variation',
            accessToken,
            shopId,
            body: {
              item_id: itemId,
              // Shopee requires a `tier_variation`/`model` list for
              // multi-variant items rather than a flat sku array like
              // TikTok's — this sends a single "Variant" tier with one
              // option per variant, which covers the common case (one
              // variation axis: size, or color, etc.). Products needing two
              // variation axes (e.g. size AND color) will need this
              // expanded once exercised against a real product.
              tier_variation: [
                {
                  name: 'Variant',
                  option_list: input.variants.map((v) => ({
                    option: [v.size, v.color, v.style]
                      .filter(Boolean)
                      .join(' / '),
                  })),
                },
              ],
              model: input.variants.map((v) => ({
                tier_index: [input.variants.indexOf(v)],
                model_sku: v.sku,
                original_price: v.priceCents / 100,
                seller_stock: [
                  { location_id: 'PHZ', stock: v.quantityAvailable },
                ],
              })),
            },
          })
          break
        } catch (err) {
          const stillBeingCreated =
            err instanceof Error && err.message.includes('product.error_busi')
          const delayMs = INIT_TIER_VARIATION_RETRY_DELAYS_MS[attempt]
          if (!stillBeingCreated || delayMs === undefined) throw err
          await sleep(delayMs)
        }
      }
    } catch (err) {
      // add_item already created the (draft) item above — if the variant
      // step fails, leaving it behind produces an orphaned draft that
      // Shopee's duplicate-detection then flags on the next retry
      // ("This product duplicates another in your shop"). Delete it so a
      // failed push doesn't block every future attempt at pushing the same
      // product.
      await callShopeeApi({
        method: 'POST',
        path: '/api/v2/product/delete_item',
        accessToken,
        shopId,
        body: { item_id: itemId },
      }).catch(() => {})
      throw err
    }

    // init_tier_variation's own response shape for the created model ids
    // isn't reliably documented (a community SDK assumed a flat
    // model_id_list, which a live call proved wrong — no such key came
    // back, crashing on `[0]`). get_model_list's shape *is* already
    // confirmed live elsewhere in this file (see getProductDetail above),
    // so this re-fetches the just-created models and matches them back to
    // variants by model_sku (== v.sku, which this adapter set) instead of
    // trusting init_tier_variation's response at all.
    //
    // Same indexing lag as init_tier_variation above, one step later:
    // get_model_list can return an empty/partial list right after
    // init_tier_variation succeeds, before Shopee's backend has actually
    // indexed the new models — confirmed live, this silently produced a
    // product.createProduct "success" whose every variant had a blank
    // externalVariantId, which pushNewProductToMarketplace's caller then
    // filtered out entirely, leaving zero rows in
    // marketplace_product_mappings despite the logged success. Retries
    // with the same backoff until every requested SKU resolves to a model
    // id, rather than accepting the first (possibly incomplete) response.
    const GET_MODEL_LIST_RETRY_DELAYS_MS = [3000, 6000, 10000]
    const requestedSkus = new Set(input.variants.map((v) => v.sku))
    let modelIdBySku = new Map<string | undefined, number>()
    for (let attempt = 0; ; attempt++) {
      const modelList = await callShopeeApi<{
        model?: { model_id: number; model_sku?: string }[]
      }>({
        method: 'GET',
        path: '/api/v2/product/get_model_list',
        accessToken,
        shopId,
        query: { item_id: String(itemId) },
      })
      modelIdBySku = new Map(
        (modelList.model ?? []).map((m) => [m.model_sku, m.model_id]),
      )
      const allResolved = [...requestedSkus].every((sku) =>
        modelIdBySku.has(sku),
      )
      const delayMs = GET_MODEL_LIST_RETRY_DELAYS_MS[attempt]
      if (allResolved || delayMs === undefined) break
      await sleep(delayMs)
    }

    return {
      externalProductId: String(itemId),
      variants: input.variants.map((v) => ({
        variantId: v.variantId,
        externalVariantId: String(modelIdBySku.get(v.sku) ?? ''),
      })),
    }
  },

  async updateFulfillment(
    connection: MarketplaceConnection,
    update: MarketplaceFulfillmentUpdate,
  ): Promise<void> {
    if (update.status === 'delivered') {
      // Shopee tracks delivery itself once a package has a real tracking
      // number moving through its logistics partner — there's no
      // documented seller-side "mark delivered" call, so there's nothing to
      // push for this status (same as TikTok's adapter).
      return
    }

    const { accessToken, shopId } = requireCredentials(connection)

    // Shopee requires querying what a given order's logistics channel
    // actually needs (pickup vs. dropoff, address/date requirements) before
    // calling ship_order — this sends the minimal dropoff-style request,
    // which is the common case for a self-arranged/3PL shipment with an
    // existing tracking number. Pickup-required channels will need this
    // expanded once exercised against a real order.
    await callShopeeApi({
      method: 'POST',
      path: '/api/v2/logistics/ship_order',
      accessToken,
      shopId,
      body: {
        order_sn: update.externalOrderId,
        dropoff: {
          tracking_number: update.trackingNumber ?? undefined,
        },
      },
    })
  },

  async getProductByExternalId(
    connection: MarketplaceConnection,
    externalProductId: string,
  ): Promise<MarketplaceProductDetail> {
    const { accessToken, shopId } = requireCredentials(connection)
    const itemId = Number(externalProductId)

    const [baseInfo, modelList] = await Promise.all([
      callShopeeApi<{
        item_list?: { item_id: number; item_name: string }[]
      }>({
        method: 'GET',
        path: '/api/v2/product/get_item_base_info',
        accessToken,
        shopId,
        query: { item_id_list: String(itemId) },
      }),
      callShopeeApi<{
        model?: { model_id: number; model_sku?: string; tier_index: number[] }[]
        tier_variation?: { option_list: { option: string }[] }[]
      }>({
        method: 'GET',
        path: '/api/v2/product/get_model_list',
        accessToken,
        shopId,
        query: { item_id: String(itemId) },
      }),
    ])

    return {
      name: (baseInfo.item_list ?? [])[0]?.item_name ?? '',
      variants: (modelList.model ?? []).map((m) => ({
        externalVariantId: String(m.model_id),
        externalSku: m.model_sku ?? null,
        optionValues: m.tier_index.map(
          (optionIdx, tierIdx) =>
            modelList.tier_variation?.[tierIdx]?.option_list[optionIdx]
              ?.option ?? '',
        ),
      })),
    }
  },

  /**
   * Not exercised against a live shop yet (see the file-level caveat) —
   * get_item_list only returns item ids/status, not names, so this makes a
   * second call (get_item_base_info) to fill them in. If titles come back
   * empty, check the real response body (surfaced via sync_logs on
   * failure) against Shopee's reference and adjust the field names below.
   */
  async listProducts(
    connection: MarketplaceConnection,
  ): Promise<MarketplaceProductSummary[]> {
    const { accessToken, shopId } = requireCredentials(connection)

    const itemIds: number[] = []
    let offset = 0
    let hasNext = true
    while (hasNext) {
      const page = await callShopeeApi<{
        item?: { item_id: number }[]
        has_next_page?: boolean
        next_offset: number
      }>({
        method: 'GET',
        path: '/api/v2/product/get_item_list',
        accessToken,
        shopId,
        query: {
          offset: offset.toString(),
          page_size: '100',
          item_status: 'NORMAL',
        },
      })
      itemIds.push(...(page.item ?? []).map((i) => i.item_id))
      hasNext = page.has_next_page ?? false
      offset = page.next_offset
    }

    if (itemIds.length === 0) return []

    const products: MarketplaceProductSummary[] = []
    for (let i = 0; i < itemIds.length; i += 50) {
      const batch = itemIds.slice(i, i + 50)
      const { item_list } = await callShopeeApi<{
        item_list?: { item_id: number; item_name?: string }[]
      }>({
        method: 'GET',
        path: '/api/v2/product/get_item_base_info',
        accessToken,
        shopId,
        query: { item_id_list: batch.join(',') },
      })
      for (const item of item_list ?? []) {
        products.push({
          externalProductId: String(item.item_id),
          name: item.item_name ?? '',
        })
      }
    }
    return products
  },
}
