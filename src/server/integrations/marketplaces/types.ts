/**
 * The contract every marketplace integration implements. The sync engine
 * (./sync-engine.ts) only ever calls methods on this interface — it never
 * imports a specific platform's client directly, so adding Shopee/Lazada
 * later means writing one new file that implements this, not touching the
 * engine or the admin UI.
 */
import type { OrderShippingAddress } from '#/lib/checkout/shipping-address'
import type {
  MarketplaceConnection,
  MarketplaceName,
  ShipmentStatus,
} from '#/types/entities'

/** The subset of our shipment lifecycle a platform's own order status can drive automatically — excludes states like 'failed'/'returned_to_sender' that only make sense from a manual staff action or a delivery exception, not a normal status progression. */
export type ImportedFulfillmentStatus = Exclude<
  ShipmentStatus,
  'failed' | 'returned_to_sender' | 'out_for_delivery'
>

/** MarketplaceName minus 'other' — every marketplace an adapter can actually implement doubles as a valid orders.source value. 'other' is a data-entry catch-all, never something the sync engine connects to. */
export type SyncableMarketplace = Exclude<MarketplaceName, 'other'>

export interface OAuthTokens {
  accessToken: string
  refreshToken: string
  /** ISO timestamp. */
  tokenExpiresAt: string
  shopId: string
  shopName?: string
  /** An opaque per-shop value some platforms (TikTok Shop) require on every signed request in addition to shopId — not every adapter needs this. */
  shopCipher?: string
}

export interface NormalizedOrderItem {
  /** The platform's own variant/SKU identifier — resolved to one of our
   *  variants via marketplace_product_mappings.external_variant_id. */
  externalVariantId: string
  externalSku: string | null
  productName: string
  variantLabel: string | null
  quantity: number
  unitPriceCents: number
}

/** What every platform's raw order shape gets normalized into before it becomes one of our `orders` rows. */
export interface NormalizedOrder {
  externalOrderId: string
  placedAt: string
  shippingAddress: OrderShippingAddress
  items: NormalizedOrderItem[]
  /** Total item amount before any discount — i.e. sum of each line's
   *  pre-discount unit price × quantity, matching how orders.subtotal_cents
   *  is defined for storefront orders (see place-order.ts). */
  subtotalCents: number
  /** Seller-funded discount only — never a platform-funded voucher/subsidy.
   *  A marketplace's own promo budget isn't money that came out of our
   *  margin, so it must not be netted into our numbers; only netSalesCents
   *  = subtotalCents - discountCents should ever reflect it. */
  discountCents: number
  shippingCents: number
  totalCents: number
  /** Fees/tax the marketplace itself deducts from the seller's payout (e.g.
   *  Shopee's commission/service/transaction fee, withholding tax) — a
   *  different concept from discountCents (a price cut the customer sees
   *  before paying): this never affects totalCents, which stays "what the
   *  customer paid" everywhere. Undefined when the platform hasn't
   *  calculated the payout yet (rather than an empty array), and undefined
   *  entirely for platforms that don't expose this breakdown. */
  platformFees?: { label: string; amountCents: number }[]
  /** A platform-funded voucher/subsidy (e.g. Shopee's shopee_voucher) —
   *  never seller-funded, so it must stay out of discountCents. Read
   *  directly from the marketplace's own voucher field, never inferred by
   *  subtracting totals. Explains the gap between subtotalCents +
   *  shippingCents and totalCents on orders where the platform funded part
   *  of the buyer's price cut. Undefined for platforms that don't expose
   *  this separately. */
  platformDiscountCents?: number
  /** True if the platform has already collected payment (the normal case —
   *  we're importing a completed sale, not taking payment ourselves). */
  isPaid: boolean
  /** True once the platform itself reports this order as cancelled (buyer
   *  cancel, seller cancel, or an auto-cancel for unpaid/unshipped orders) —
   *  checked on every pull, not just at first import, so a cancellation that
   *  happens on the platform *after* we already imported the order still
   *  gets mirrored onto our own orders.status. */
  isCancelled: boolean
  /** The platform's own free-text reason for a cancellation (e.g. TikTok's
   *  order.cancel_reason), when it reported one. Kept as raw text rather
   *  than mapped onto our fixed cancellation_reason enum — a platform can
   *  cancel an order for reasons we have no matching category for (a failed
   *  delivery after repeated courier attempts, for instance), and showing
   *  staff the platform's own wording beats guessing a taxonomy for it. */
  cancellationDetail: string | null
  /** Reflects wherever the order actually is in the platform's own fulfillment lifecycle (awaiting shipment, awaiting courier collection, in transit, delivered) — not just whether a tracking number exists, since a platform can assign one before the courier actually collects the parcel. Null if the platform gave us nothing to go on. */
  fulfillmentInfo: {
    status: ImportedFulfillmentStatus
    carrier: string | null
    trackingNumber: string | null
  } | null
}

/** Mirrors the DB's return_status enum (see 0001_init_schema.sql) — every
 *  platform return status gets mapped onto one of these five. */
export type NormalizedReturnStatus =
  'requested' | 'approved' | 'received' | 'refunded' | 'rejected'

/** One returned line item from a platform buyer-initiated return/refund
 *  request. A single platform "return" can cover several SKUs — adapters
 *  fan that out into one NormalizedReturn per SKU, matching our returns
 *  table's one-row-per-order-item shape (see 0001_init_schema.sql). */
export interface NormalizedReturn {
  /** Unique per platform line item (not just per return) so re-pulling the
   *  same return on every cron run stays a safe no-op/update rather than a
   *  duplicate insert — see returns.external_return_id's unique index. */
  externalReturnId: string
  externalOrderId: string
  externalVariantId: string
  quantity: number
  status: NormalizedReturnStatus
  /** The platform's own reason text (e.g. "Change of mind") — stored as-is rather than mapped onto a fixed taxonomy. */
  reason: string
  refundAmountCents: number | null
  requestedAt: string
  /** The buyer's return parcel tracking number and courier, once they've
   *  shipped it back (TikTok Shop reports these on the return record).
   *  Omitted/null when the platform hasn't given one. */
  returnTrackingNumber?: string | null
  returnCarrier?: string | null
  /** When the platform finished the return (refunded/rejected), if it says
   *  so. Used as the "came back" date instead of the sync time, so a late
   *  or catch-up pull doesn't put old returns on today's list. */
  resolvedAt?: string | null
}

/** A category the platform requires every product to be filed under. Only leaf categories (isLeaf) are selectable when creating a product. */
export interface MarketplaceCategory {
  id: string
  name: string
  isLeaf: boolean
}

export interface MarketplaceCategoryAttributeValue {
  id: string
  name: string
}

/** A field the platform requires (or allows) once a category is chosen — e.g. "Material", "Color". If `values` is set, the attribute must be answered from that fixed list rather than free text. */
export interface MarketplaceCategoryAttribute {
  id: string
  name: string
  required: boolean
  values: MarketplaceCategoryAttributeValue[] | null
}

export interface MarketplaceCategoryAttributeAnswer {
  attributeId: string
  valueId?: string
  value?: string
}

export interface NewMarketplaceProductVariant {
  variantId: string
  sku: string
  size: string | null
  color: string | null
  style: string | null
  priceCents: number
  quantityAvailable: number
}

export interface NewMarketplaceProduct {
  name: string
  description: string
  /** Our own hosted image URLs — each adapter is responsible for fetching and re-uploading these through whatever image API the platform requires. */
  images: string[]
  categoryId: string
  attributeValues: MarketplaceCategoryAttributeAnswer[]
  variants: NewMarketplaceProductVariant[]
}

export interface CreatedMarketplaceProduct {
  externalProductId: string
  /** One entry per input variant (matched by sku), so the caller can create marketplace_product_mappings rows. */
  variants: { variantId: string; externalVariantId: string }[]
}

export interface MarketplaceFulfillmentUpdate {
  externalOrderId: string
  carrier: string | null
  trackingNumber: string | null
  status: 'shipped' | 'delivered'
}

export interface MarketplaceProductVariantDetail {
  externalVariantId: string
  externalSku: string | null
  /** The platform's own variant option values (e.g. ["S"], or ["S", "Red"] for a size+color combo), in whatever order the platform returns them. Matched against our variant's size/color/style by exact, case-sensitive value equality — connecting to an existing listing requires every value to line up exactly, the same way it works in the seller's existing Shopify-side sync app. */
  optionValues: string[]
}

export interface MarketplaceProductDetail {
  name: string
  variants: MarketplaceProductVariantDetail[]
}

/** One entry from the platform's product catalog — just enough to match against our own product titles. */
export interface MarketplaceProductSummary {
  externalProductId: string
  name: string
}

export interface MarketplaceAdapter {
  readonly marketplace: MarketplaceName

  /** Builds the URL to send the staff member to in order to authorize this app on the platform. */
  getAuthorizationUrl: (state: string) => string

  /** Exchanges the `code` param from the OAuth callback redirect for real tokens. `shopId` is required by platforms (Shopee) whose token exchange needs it up front — ignored by platforms (TikTok) that derive the shop from the token itself. */
  exchangeCodeForTokens: (code: string, shopId?: string) => Promise<OAuthTokens>

  /** Uses a still-valid refresh token to get a new access token before the old one expires. `shopId` is required by platforms (Shopee) whose refresh call needs it — ignored otherwise. */
  refreshTokens: (refreshToken: string, shopId?: string) => Promise<OAuthTokens>

  /** Pushes our current stock count for one variant to the platform. */
  pushInventory: (
    connection: MarketplaceConnection,
    externalProductId: string,
    externalVariantId: string,
    quantity: number,
  ) => Promise<void>

  /** Sets a variant's live selling price on the platform — used to mirror
   *  an active storefront sale (see sync-engine.ts's pushPriceForAllProducts).
   *  Optional: only implemented where a platform's API actually supports a
   *  direct price update (Shopee and TikTok Shop, so far — Lazada doesn't
   *  have one wired up yet). */
  updatePrice?: (
    connection: MarketplaceConnection,
    externalProductId: string,
    externalVariantId: string,
    priceCents: number,
  ) => Promise<void>

  /** Fetches raw order objects created/updated on the platform since `since`. */
  pullOrders: (
    connection: MarketplaceConnection,
    since: Date,
    options?: {
      /**
       * Given a batch of this platform's order ids, resolves to the subset
       * that already exist locally — one batched lookup, not one per id.
       * Optional: only sync-engine.ts's caller supplies it, and only an
       * adapter with a per-order enrichment fetch worth skipping for an
       * already-imported order needs to use it (currently just Shopee's
       * fetchOrderIncome — see its pullOrders). Adapters without that
       * problem (e.g. TikTok Shop, whose search endpoint already returns
       * everything needed in one call) can ignore this entirely.
       */
      filterExistingExternalOrderIds?: (ids: string[]) => Promise<Set<string>>
    },
  ) => Promise<Record<string, unknown>[]>

  /**
   * Fetches raw order objects by their platform id directly, bypassing
   * whatever time-window/pagination the platform's "list changed orders"
   * endpoint uses for pullOrders. Exists specifically for reconciliation —
   * pullOrders' update_time_ge search has been observed (TikTok Shop, see
   * reconcileNonTerminalOrders) to sometimes not re-surface an order for a
   * long stretch after a real change (e.g. a tracking number attached
   * post-collection-arrangement, or a platform-side auto-cancellation) even
   * though the order is well within the lookback window — fetching by id
   * sidesteps that class of bug entirely rather than debugging it platform
   * by platform. Optional: only implemented where this gap has actually
   * been observed live.
   */
  pullOrdersByIds?: (
    connection: MarketplaceConnection,
    externalOrderIds: string[],
  ) => Promise<Record<string, unknown>[]>

  /**
   * Re-fetches the fee/tax breakdown the platform deducts from the seller's
   * payout for one already-imported order. pullOrders' per-order enrichment
   * fetch (see its filterExistingExternalOrderIds option) only ever runs
   * once, at first import — but a platform's own payout calculation can
   * keep filling in additional fee lines asynchronously well after that,
   * on its own schedule, independent of the order's own status. Confirmed
   * live: Shopee order 260930D5QR0GXE's fee breakdown, captured same-day as
   * the order was placed, was missing a ₱13 "Ads Sales Top Up Fee" line
   * that only appeared in Shopee's own seller-center payment info the next
   * day — the escrow record isn't finalized atomically. Returns null when
   * the platform hasn't calculated anything yet (distinct from an empty
   * array, which means "calculated, zero fees"). Optional: only
   * implemented where a platform exposes this breakdown at all (currently
   * Shopee) — see sync-engine.ts's reconcilePlatformFees.
   */
  refreshPlatformFees?: (
    connection: MarketplaceConnection,
    externalOrderId: string,
  ) => Promise<{ label: string; amountCents: number }[] | null>

  /** Normalizes one raw platform order into our internal shape. */
  mapOrderToInternalFormat: (
    platformOrderData: Record<string, unknown>,
  ) => NormalizedOrder

  /** Fetches raw return/refund-request objects created/updated on the platform since `since`. */
  pullReturns: (
    connection: MarketplaceConnection,
    since: Date,
  ) => Promise<Record<string, unknown>[]>

  /** Normalizes one raw platform return into our internal shape — an array since one platform return can span several SKUs (see NormalizedReturn). */
  mapReturnToInternalFormat: (
    platformReturnData: Record<string, unknown>,
  ) => NormalizedReturn[]

  /** Searches the platform's (usually very deep) category tree by keyword, returning matching leaf categories a product can actually be filed under. */
  listCategories: (
    connection: MarketplaceConnection,
    query: string,
  ) => Promise<MarketplaceCategory[]>

  /** Fetches the attributes a product must (or can) specify once filed under this category. */
  getCategoryAttributes: (
    connection: MarketplaceConnection,
    categoryId: string,
  ) => Promise<MarketplaceCategoryAttribute[]>

  /** Creates a brand-new listing on the platform — uploading images, creating every variant — from our product data. Used the first time a product is pushed to this channel, as opposed to pushInventory which only updates stock on an already-linked listing. */
  createProduct: (
    connection: MarketplaceConnection,
    input: NewMarketplaceProduct,
  ) => Promise<CreatedMarketplaceProduct>

  /** Tells the platform an order has shipped or been delivered, so its own status/tracking display stays accurate instead of showing "unfulfilled" forever. */
  updateFulfillment: (
    connection: MarketplaceConnection,
    update: MarketplaceFulfillmentUpdate,
  ) => Promise<void>

  /** Fetches an existing listing's title and variants by the platform's own product id — used to validate an exact title/variant match before connecting to it, rather than trusting a manually-typed SKU id. Throws if no such product exists. */
  getProductByExternalId: (
    connection: MarketplaceConnection,
    externalProductId: string,
  ) => Promise<MarketplaceProductDetail>

  /** Lists every product currently listed on the platform's own catalog (title + id only) — used to auto-match against our local product titles instead of requiring staff to paste in each external product id by hand. */
  listProducts: (
    connection: MarketplaceConnection,
  ) => Promise<MarketplaceProductSummary[]>
}

export class MarketplaceNotConnectedError extends Error {
  constructor(marketplace: MarketplaceName) {
    super(`${marketplace} is not connected.`)
    this.name = 'MarketplaceNotConnectedError'
  }
}

export class AdapterNotImplementedError extends Error {
  constructor(marketplace: MarketplaceName) {
    super(`The ${marketplace} integration isn't built yet.`)
    this.name = 'AdapterNotImplementedError'
  }
}
