/**
 * The core orchestration layer every cron job / admin action goes through.
 * This file never imports a platform-specific client — only ./registry.ts
 * (which resolves a MarketplaceName to a MarketplaceAdapter) and the
 * MarketplaceAdapter interface. Adding Shopee/Lazada support later never
 * requires touching this file.
 */
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { getErrorMessage } from '#/lib/utils/errors'
import { chunkArray, fetchAllRows } from '#/lib/utils/paginate'
import {
  getActiveAutomaticDiscountsFresh,
  resolveSalePrices,
} from '#/server/storefront/automatic-sales'
import { getAdapter, IMPLEMENTED_MARKETPLACES } from './registry'
import type {
  MarketplaceCategory,
  MarketplaceCategoryAttribute,
  MarketplaceCategoryAttributeAnswer,
  NormalizedOrder,
  NormalizedReturn,
  SyncableMarketplace,
} from './types'
import { MarketplaceNotConnectedError } from './types'
import type {
  MarketplaceConnection,
  MarketplaceName,
  OrderStatus,
} from '#/types/entities'

const MAX_ATTEMPTS = 3
const BASE_RETRY_DELAY_MS = 500

// The owner wants a standing reserve of stock that only ever sells on the
// website — Shopee/TikTok should never see the last few units of anything,
// so a sellout on a marketplace can't outrun what's actually left to fulfil.
// Applied once here (both on first push and every resync) rather than at
// each call site, so nothing can push a raw, un-buffered count by accident.
const MARKETPLACE_STOCK_BUFFER = 3

function applyStockBuffer(quantity: number): number {
  return Math.max(0, quantity - MARKETPLACE_STOCK_BUFFER)
}
const STATUSES_BEFORE_SHIPPED = new Set([
  'pending_payment',
  'paid',
  'processing',
  'packed',
])
const TERMINAL_ORDER_STATUSES = new Set<OrderStatus>([
  'cancelled',
  'refunded',
  'failed',
])

/** The parcel already left us — a cancellation brings a real unit back. */
const SHIPPED_STATUSES = new Set<OrderStatus>(['shipped', 'delivered'])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function logSync(
  marketplace: MarketplaceName,
  operation: string,
  status: 'success' | 'failed',
  detail: Record<string, unknown>,
  errorMessage?: string,
): Promise<void> {
  const admin = getSupabaseAdminClient()
  await admin.from('sync_logs').insert({
    marketplace,
    operation,
    status,
    detail,
    error_message: errorMessage ?? null,
  })
}

async function getActiveConnection(
  marketplace: MarketplaceName,
): Promise<MarketplaceConnection | null> {
  const admin = getSupabaseAdminClient()
  const { data, error } = await admin
    .from('marketplace_connections')
    .select('*')
    .eq('marketplace', marketplace)
    .eq('status', 'active')
    .maybeSingle()
  if (error) throw error
  return data
}

/**
 * Ensures the connection's access token is still valid, refreshing it first
 * if it's expired (or about to, within a 5-minute buffer). Every call site
 * that's about to use a connection's token should go through this rather
 * than reading access_token_encrypted directly.
 *
 * Exported (unlike the rest of this file's internals) so admin/tiktok-
 * finance.ts can refresh before an ad-hoc Finance API call — that call
 * doesn't go through this engine's own sync/cron paths, which otherwise
 * keep the token fresh as a side effect of running regularly.
 */
export async function ensureFreshConnection(
  connection: MarketplaceConnection,
): Promise<MarketplaceConnection> {
  const expiresAt = connection.token_expires_at
    ? new Date(connection.token_expires_at).getTime()
    : 0
  const needsRefresh = expiresAt - Date.now() < 5 * 60 * 1000
  if (!needsRefresh || !connection.refresh_token_encrypted) return connection

  const admin = getSupabaseAdminClient()
  const adapter = getAdapter(connection.marketplace)
  try {
    const tokens = await adapter.refreshTokens(
      connection.refresh_token_encrypted,
      connection.external_shop_id ?? undefined,
    )
    const { data: updated, error } = await admin
      .from('marketplace_connections')
      .update({
        access_token_encrypted: tokens.accessToken,
        refresh_token_encrypted: tokens.refreshToken,
        token_expires_at: tokens.tokenExpiresAt,
        status: 'active',
      })
      .eq('id', connection.id)
      .select('*')
      .single()
    if (error) throw error
    await logSync(connection.marketplace, 'refresh_token', 'success', {
      connectionId: connection.id,
    })
    return updated
  } catch (err) {
    await logSync(
      connection.marketplace,
      'refresh_token',
      'failed',
      { connectionId: connection.id },
      getErrorMessage(err),
    )
    await admin
      .from('marketplace_connections')
      .update({ status: 'error' })
      .eq('id', connection.id)
    throw err
  }
}

// ---------------------------------------------------------------------------
// Inventory push
// ---------------------------------------------------------------------------

interface MappingRow {
  id: string
  marketplace_connection_id: string
  external_variant_id: string
  external_product_id: string | null
  // Optional so older callers that don't select them still type-check.
  // sync_status lets a push that keeps failing log once (when it first
  // breaks) instead of on every scheduled retry — see pushOneMapping.
  sync_status?: string | null
  last_pushed_quantity?: number | null
}

/** What a marketplace should show for a given website-available count.
 *  Exported so the cron/tests compute the same number pushOneMapping pushes. */
export function marketplaceQuantityFor(rawQuantity: number): number {
  return applyStockBuffer(rawQuantity)
}

async function pushOneMapping(
  connection: MarketplaceConnection,
  mapping: MappingRow,
  rawQuantity: number,
  options?: { force?: boolean; logSuccess?: boolean },
): Promise<void> {
  // Inventory sync is an explicit per-channel opt-in (off by default) — a
  // channel connected here may already have its stock managed by another
  // tool (e.g. an existing Shopify sync app), and pushing our numbers
  // uninvited risks visibly overwriting whatever that other tool just set.
  // A `force`d call is different: staff explicitly clicked "Sync now" on
  // one specific product, so there's no "uninvited" push to worry about.
  if (!connection.inventory_sync_enabled && !options?.force) return

  const quantity = applyStockBuffer(rawQuantity)

  const admin = getSupabaseAdminClient()

  // TikTok's inventory endpoint is scoped under the product id, not just
  // the variant — a mapping created before that id was tracked (or one
  // that still needs reconnecting) can't be pushed at all. Fail clearly
  // instead of calling the API with a broken path.
  const alreadyFailing = mapping.sync_status === 'error'
  // A staff "Sync now" click (force) always logs, so they see the result.
  const logFailure = !alreadyFailing || Boolean(options?.force)

  if (!mapping.external_product_id) {
    // Logged once, when the mapping first goes into error — a mapping with
    // no product id fails the same way on every scheduled run, and logging
    // it each time buried real failures under the same 81 rows a day.
    if (logFailure) {
      await logSync(
        connection.marketplace,
        'push_inventory',
        'failed',
        { mappingId: mapping.id },
        'No TikTok product id on file for this mapping — reconnect this product (Connect existing, or Auto-connect by title/SKU) to fix inventory sync.',
      )
    }
    await admin
      .from('marketplace_product_mappings')
      .update({ sync_status: 'error' })
      .eq('id', mapping.id)
    return
  }

  const adapter = getAdapter(connection.marketplace)
  let lastError = ''

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const fresh = await ensureFreshConnection(connection)
      await adapter.pushInventory(
        fresh,
        mapping.external_product_id,
        mapping.external_variant_id,
        quantity,
      )
      await admin
        .from('marketplace_product_mappings')
        .update({
          sync_status: 'synced',
          last_synced_at: new Date().toISOString(),
          last_pushed_quantity: quantity,
        })
        .eq('id', mapping.id)
      // Suppressed for pushInventoryForAllProducts (options.logSuccess:
      // false) — sync_status/last_synced_at above already record success
      // on the mapping row itself, so a per-mapping success row here was
      // pure duplicate bookkeeping at catalog scale. Every other caller
      // (a real-time sale via pushInventoryForVariant, or an admin "sync
      // now"/"force" click) still gets one, unchanged — logSuccess
      // defaults to true.
      // A mapping recovering from an error always gets a success row (even
      // in a bulk run), so sync_logs shows when a failure was resolved.
      if ((options?.logSuccess ?? true) || alreadyFailing) {
        await logSync(connection.marketplace, 'push_inventory', 'success', {
          mappingId: mapping.id,
          quantity,
          attempt,
          ...(alreadyFailing ? { recovered: true } : {}),
        })
      }
      return
    } catch (err) {
      lastError = getErrorMessage(err)
      if (attempt < MAX_ATTEMPTS) {
        await sleep(BASE_RETRY_DELAY_MS * 2 ** (attempt - 1))
      }
    }
  }

  // One row per failing mapping, after every retry is used up — not one per
  // attempt (which tripled the count), and not again on later scheduled
  // runs while it stays broken. The mapping's sync_status='error' is the
  // standing record until a push succeeds (which logs `recovered: true`).
  if (logFailure) {
    await logSync(
      connection.marketplace,
      'push_inventory',
      'failed',
      { mappingId: mapping.id, quantity, attempts: MAX_ATTEMPTS },
      lastError,
    )
  }
  await admin
    .from('marketplace_product_mappings')
    .update({ sync_status: 'error' })
    .eq('id', mapping.id)
}

/**
 * Pushes this variant's current available stock to every marketplace it's
 * mapped to. Known limitation (last-write-wins): if the same variant sells
 * on two channels within moments of each other, whichever push lands last
 * "wins" and the other channel briefly shows a stale count until the next
 * push/reconciliation — there's no cross-channel stock lock. Acceptable for
 * now; revisit if oversells become a real problem.
 */
export async function pushInventoryForVariant(
  variantId: string,
  options?: { force?: boolean },
): Promise<void> {
  const admin = getSupabaseAdminClient()

  const { data: inventoryRow, error: inventoryError } = await admin
    .from('inventory')
    .select('quantity_available')
    .eq('variant_id', variantId)
    .maybeSingle()
  if (inventoryError) throw inventoryError
  const quantity = inventoryRow?.quantity_available ?? 0

  const { data: mappings, error: mappingsError } = await admin
    .from('marketplace_product_mappings')
    .select(
      'id, marketplace_connection_id, external_variant_id, external_product_id, sync_status',
    )
    .eq('variant_id', variantId)
  if (mappingsError) throw mappingsError
  if (mappings.length === 0) return

  const connectionIds = Array.from(
    new Set(mappings.map((m) => m.marketplace_connection_id)),
  )
  const { data: connections, error: connectionsError } = await admin
    .from('marketplace_connections')
    .select('*')
    .in('id', connectionIds)
  if (connectionsError) throw connectionsError
  const connectionsById = new Map(connections.map((c) => [c.id, c]))

  for (const mapping of mappings) {
    const connection = connectionsById.get(mapping.marketplace_connection_id)
    if (!connection || connection.status !== 'active') continue
    await pushOneMapping(connection, mapping, quantity, options)
  }
}

interface InventoryPushItem {
  mapping: MappingRow & { variant_id: string }
  rawQuantity: number
  targetQuantity: number
}

/**
 * Every mapping for one connection, paired with its variant's current
 * available stock and the quantity the marketplace should show. Mappings
 * are paged (.range) — an unpaged select silently stops at PostgREST's
 * 1,000-row cap, which is exactly how ~100 mappings per channel went
 * un-pushed for weeks once Shopee/TikTok passed 1,000 mappings each.
 */
async function loadInventoryPushItems(
  connection: MarketplaceConnection,
): Promise<InventoryPushItem[]> {
  const admin = getSupabaseAdminClient()
  const mappings = await fetchAllRows<MappingRow & { variant_id: string }>(
    (offset) =>
      admin
        .from('marketplace_product_mappings')
        .select(
          'id, marketplace_connection_id, external_variant_id, external_product_id, variant_id, sync_status, last_pushed_quantity',
        )
        .eq('marketplace_connection_id', connection.id)
        .order('id')
        .range(offset, offset + 999),
  )

  // Batched ahead of the loop instead of one inventory SELECT per mapping,
  // chunked so the .in() list never gets long enough to be rejected (see
  // the postgrest-large-in-filter note). A variant with no inventory row
  // counts as 0, same as pushInventoryForVariant's `?? 0`.
  const uniqueVariantIds = Array.from(
    new Set(mappings.map((m) => m.variant_id)),
  )
  const inventoryByVariantId = new Map<string, number>()
  for (const ids of chunkArray(uniqueVariantIds, 200)) {
    const { data: batch, error: inventoryError } = await admin
      .from('inventory')
      .select('variant_id, quantity_available')
      .in('variant_id', ids)
    if (inventoryError) throw inventoryError
    for (const row of batch) {
      inventoryByVariantId.set(row.variant_id, row.quantity_available)
    }
  }

  return mappings.map((mapping) => {
    const rawQuantity = inventoryByVariantId.get(mapping.variant_id) ?? 0
    return {
      mapping,
      rawQuantity,
      targetQuantity: marketplaceQuantityFor(rawQuantity),
    }
  })
}

/** Sold-out first: a variant that just hit 0 is the one that can oversell,
 *  so its 0 goes out before any other change in the same run. */
function zerosFirst(items: InventoryPushItem[]): InventoryPushItem[] {
  return [...items].sort(
    (a, b) => Number(a.targetQuantity !== 0) - Number(b.targetQuantity !== 0),
  )
}

async function pushInventoryItems(
  connection: MarketplaceConnection,
  items: InventoryPushItem[],
  options?: { force?: boolean },
): Promise<void> {
  // Concurrent, not one mapping at a time — sequential pushes over a
  // catalog this size run well past a serverless function's time limit.
  // mapWithConcurrency hands items out in order, so zerosFirst's ordering
  // is preserved in when each push starts.
  await mapWithConcurrency(
    zerosFirst(items),
    DETAIL_FETCH_CONCURRENCY,
    async (item) => {
      await pushOneMapping(connection, item.mapping, item.rawQuantity, {
        ...options,
        logSuccess: false,
      })
    },
  )
}

/**
 * Re-pushes every mapping for a marketplace — used by the daily cron and the
 * frequent "full" reconcile (respects inventory_sync_enabled, the normal
 * opt-in gate) and the admin "Sync all products" button (force:true — a
 * deliberate manual click, same reasoning as syncProductNow's single-item
 * force). Includes mappings already in error, so they get retried here.
 */
export async function pushInventoryForAllProducts(
  marketplace: MarketplaceName,
  options?: { force?: boolean },
): Promise<{ attempted: number }> {
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  const items = await loadInventoryPushItems(connection)
  await pushInventoryItems(connection, items, options)
  return { attempted: items.length }
}

/**
 * Pushes only mappings whose marketplace quantity is out of date — what
 * should be showing now differs from what was last pushed. Run every
 * minute or so (and right after each order pull), this is how a sale on
 * any channel (website checkout, a TikTok/Shopee order import, a cancel or
 * a staff edit) reaches the other channels quickly, without every
 * stock-changing code path having to remember to push. Cheap when nothing
 * changed: a few DB reads and zero marketplace calls.
 *
 * Mappings already in error are skipped here and left to the full
 * reconcile (pushInventoryForAllProducts) — that's the backoff, so a
 * broken mapping is retried every reconcile, not every minute.
 */
export async function pushChangedInventory(
  marketplace: MarketplaceName,
): Promise<{ checked: number; pushed: number; soldOut: number }> {
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)
  if (!connection.inventory_sync_enabled) {
    return { checked: 0, pushed: 0, soldOut: 0 }
  }

  const items = await loadInventoryPushItems(connection)
  const stale = items.filter(
    (item) =>
      item.mapping.sync_status !== 'error' &&
      item.mapping.last_pushed_quantity !== item.targetQuantity,
  )
  await pushInventoryItems(connection, stale)
  return {
    checked: items.length,
    pushed: stale.length,
    soldOut: stale.filter((i) => i.targetQuantity === 0).length,
  }
}

// ---------------------------------------------------------------------------
// Price push
// ---------------------------------------------------------------------------

// Same shape as MappingRow, plus variant_id — every price-push query below
// selects it (needed to look up the variant's own price_cents/product_id),
// unlike the inventory mappings query, which already gets variant_id from
// its caller instead.
type PriceMappingRow = MappingRow & { variant_id: string }

async function pushOnePriceMapping(
  connection: MarketplaceConnection,
  mapping: PriceMappingRow,
  priceCents: number,
  options?: { force?: boolean; logSuccess?: boolean },
): Promise<void> {
  // Same opt-in reasoning as pushOneMapping's inventory gate — a channel's
  // price may be managed by another tool, so this only ever runs uninvited
  // once staff explicitly turn it on (or force a manual sync).
  if (!connection.price_sync_enabled && !options?.force) return

  const adapter = getAdapter(connection.marketplace)
  // Not every marketplace has a price-update endpoint wired up yet (see
  // MarketplaceAdapter.updatePrice's doc comment) — silently skip rather
  // than logging a failure for something that was never expected to work.
  if (!adapter.updatePrice) return

  if (!mapping.external_product_id) {
    await logSync(
      connection.marketplace,
      'push_price',
      'failed',
      { mappingId: mapping.id },
      'No external product id on file for this mapping — reconnect this product to fix price sync.',
    )
    return
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const fresh = await ensureFreshConnection(connection)
      await adapter.updatePrice(
        fresh,
        mapping.external_product_id,
        mapping.external_variant_id,
        priceCents,
      )
      // Suppressed for pushPriceForAllProducts (options.logSuccess: false)
      // — same reasoning as pushOneMapping's inventory success log above.
      // Every other caller (pushPriceForProducts' forced scoped resync)
      // still gets one, unchanged — logSuccess defaults to true.
      if (options?.logSuccess ?? true) {
        await logSync(connection.marketplace, 'push_price', 'success', {
          mappingId: mapping.id,
          priceCents,
          attempt,
        })
      }
      return
    } catch (err) {
      await logSync(
        connection.marketplace,
        'push_price',
        'failed',
        { mappingId: mapping.id, priceCents, attempt },
        getErrorMessage(err),
      )
      if (attempt < MAX_ATTEMPTS) {
        await sleep(BASE_RETRY_DELAY_MS * 2 ** (attempt - 1))
      }
    }
  }
}

/**
 * Marketplaces whose price sync should mirror an active storefront sale on
 * top of the connection's markup. TikTok Shop is deliberately excluded —
 * staff manage TikTok's own promotions directly inside TikTok Seller
 * Center, so pushing our own sale price there on top would stack two
 * separate discounts on the same order (confirmed live: a TikTok order
 * showed both a mirrored storefront-sale gap *and* its own real
 * payment.seller_discount, reducing the price twice for one sale). Add a
 * marketplace here only when staff have confirmed they want this app's own
 * sales, not that marketplace's native promo tools, to control its price.
 */
const MARKETPLACES_WITH_SALE_MIRRORING = new Set<MarketplaceName>(['shopee'])

/**
 * Re-prices every mapping for a marketplace to whatever it should currently
 * show: the connection's marked-up regular price (price_cents inflated by
 * price_markup_percent — e.g. Shopee lists 10% above the website), further
 * discounted by whatever active storefront sale applies (only for
 * marketplaces in MARKETPLACES_WITH_SALE_MIRRORING above), or just the
 * marked-up regular price otherwise. Discounts are read fresh (bypassing
 * getActiveAutomaticDiscounts' 15s cache) since this can run synchronously
 * right after an admin discount save and must reflect it immediately.
 * Mirrors pushInventoryForAllProducts exactly, including the concurrency
 * reasoning.
 */
async function repriceOneMapping(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  connection: MarketplaceConnection,
  activeDiscounts: Awaited<ReturnType<typeof getActiveAutomaticDiscountsFresh>>,
  mapping: PriceMappingRow,
  options?: { force?: boolean; logSuccess?: boolean },
  // Optional preloaded {price_cents, product_id} for this mapping's variant
  // — pushPriceForAllProducts below batches this ahead of the loop instead
  // of every mapping doing its own SELECT. Left undefined (falls back to
  // the original live fetch, unchanged) for pushPriceForProducts' scoped
  // resync, which isn't part of this optimization's scope.
  preloadedVariant?: { price_cents: number; product_id: string },
): Promise<void> {
  const variant =
    preloadedVariant ??
    (
      await admin
        .from('product_variants')
        .select('price_cents, product_id')
        .eq('id', mapping.variant_id)
        .maybeSingle()
    ).data
  if (!variant) return

  const markedUpPriceCents = Math.round(
    variant.price_cents * (1 + connection.price_markup_percent / 100),
  )
  let priceCents = markedUpPriceCents
  if (MARKETPLACES_WITH_SALE_MIRRORING.has(connection.marketplace)) {
    const sales = await resolveSalePrices(admin, activeDiscounts, [
      {
        id: mapping.variant_id,
        productId: variant.product_id,
        priceCents: markedUpPriceCents,
      },
    ])
    priceCents =
      sales.get(mapping.variant_id)?.salePriceCents ?? markedUpPriceCents
  }

  await pushOnePriceMapping(connection, mapping, priceCents, options)
}

export async function pushPriceForAllProducts(
  marketplace: MarketplaceName,
  options?: { force?: boolean },
): Promise<{ attempted: number }> {
  const admin = getSupabaseAdminClient()
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  const adapter = getAdapter(marketplace)
  if (!adapter.updatePrice) return { attempted: 0 }

  const mappings = await fetchAllRows((offset) =>
    admin
      .from('marketplace_product_mappings')
      .select(
        'id, marketplace_connection_id, external_variant_id, external_product_id, variant_id',
      )
      .eq('marketplace_connection_id', connection.id)
      .order('id')
      .range(offset, offset + 999),
  )

  // Batched ahead of the loop instead of one product_variants SELECT per
  // mapping inside repriceOneMapping — same reasoning and same chunk size
  // as pushInventoryForAllProducts' inventory batch above. A variant_id
  // missing from the result (deleted variant, say) resolves to `undefined`
  // in the map, which repriceOneMapping already treats identically to its
  // old !variant early-return.
  const CHUNK_SIZE = 200
  const uniqueVariantIds = Array.from(
    new Set(mappings.map((m) => m.variant_id)),
  )
  const variantsById = new Map<
    string,
    { price_cents: number; product_id: string }
  >()
  for (let i = 0; i < uniqueVariantIds.length; i += CHUNK_SIZE) {
    const { data: batch, error: variantsError } = await admin
      .from('product_variants')
      .select('id, price_cents, product_id')
      .in('id', uniqueVariantIds.slice(i, i + CHUNK_SIZE))
    if (variantsError) throw variantsError
    for (const v of batch) {
      variantsById.set(v.id, {
        price_cents: v.price_cents,
        product_id: v.product_id,
      })
    }
  }

  const activeDiscounts = await getActiveAutomaticDiscountsFresh(admin)

  await mapWithConcurrency(mappings, DETAIL_FETCH_CONCURRENCY, (mapping) =>
    repriceOneMapping(
      admin,
      connection,
      activeDiscounts,
      mapping,
      { ...options, logSuccess: false },
      variantsById.get(mapping.variant_id),
    ),
  )

  return { attempted: mappings.length }
}

/**
 * Forced, scoped re-price for a specific set of local products on one
 * marketplace — used after revalidateAllMappedProducts repairs a drifted
 * mapping (e.g. Shopee regenerating a variant's model_id), so the
 * newly-corrected mapping gets the right *price* immediately too, not just
 * the stock pushInventoryForProducts already handles. Without this, a
 * repaired product's price stayed stale until someone manually toggled
 * price sync off/on to force a full-catalog re-push.
 */
export async function pushPriceForProducts(
  marketplace: MarketplaceName,
  productIds: string[],
): Promise<{ attempted: number }> {
  if (productIds.length === 0) return { attempted: 0 }
  const admin = getSupabaseAdminClient()
  const connection = await getActiveConnection(marketplace)
  if (!connection) return { attempted: 0 }

  const adapter = getAdapter(marketplace)
  if (!adapter.updatePrice) return { attempted: 0 }

  // Chunked for the same reason as pushInventoryForProducts — see its
  // comment on Supabase's edge rejecting an over-length `.in()` filter URL.
  const CHUNK_SIZE = 200
  const variantIds: string[] = []
  for (let i = 0; i < productIds.length; i += CHUNK_SIZE) {
    const { data: batch, error } = await admin
      .from('product_variants')
      .select('id')
      .in('product_id', productIds.slice(i, i + CHUNK_SIZE))
    if (error) throw error
    variantIds.push(...batch.map((v) => v.id))
  }
  if (variantIds.length === 0) return { attempted: 0 }

  const mappings: PriceMappingRow[] = []
  for (let i = 0; i < variantIds.length; i += CHUNK_SIZE) {
    const { data: batch, error } = await admin
      .from('marketplace_product_mappings')
      .select(
        'id, marketplace_connection_id, external_variant_id, external_product_id, variant_id',
      )
      .eq('marketplace_connection_id', connection.id)
      .in('variant_id', variantIds.slice(i, i + CHUNK_SIZE))
    if (error) throw error
    mappings.push(...batch)
  }
  if (mappings.length === 0) return { attempted: 0 }

  const activeDiscounts = await getActiveAutomaticDiscountsFresh(admin)

  await mapWithConcurrency(mappings, DETAIL_FETCH_CONCURRENCY, (mapping) =>
    repriceOneMapping(admin, connection, activeDiscounts, mapping, {
      force: true,
    }),
  )

  return { attempted: mappings.length }
}

/**
 * Forced, concurrent push for a specific set of local products — every
 * marketplace each variant is mapped to, not just one. Used after
 * revalidateAllMappedProducts to immediately push correct stock for
 * whatever it just repaired, without re-pushing the *entire* catalog (see
 * pushInventoryForAllProducts, which already does that and is
 * unnecessarily slow for this narrower case).
 */
export async function pushInventoryForProducts(
  productIds: string[],
): Promise<{ attempted: number }> {
  if (productIds.length === 0) return { attempted: 0 }
  const admin = getSupabaseAdminClient()

  // Chunked rather than one `.in('product_id', productIds)` for the whole
  // list — see revalidateAllMappedProducts' comment on why a large id list
  // in a single filter is dangerous (Supabase's edge rejects an
  // over-length request URL with a plain-text "Bad Request" body). Low
  // risk at today's catalog size, but cheap to guard against for good.
  const CHUNK_SIZE = 200
  const variants: { id: string }[] = []
  for (let i = 0; i < productIds.length; i += CHUNK_SIZE) {
    const { data: batch, error } = await admin
      .from('product_variants')
      .select('id')
      .in('product_id', productIds.slice(i, i + CHUNK_SIZE))
    if (error) throw error
    variants.push(...batch)
  }

  await mapWithConcurrency(variants, DETAIL_FETCH_CONCURRENCY, (v) =>
    pushInventoryForVariant(v.id, { force: true }),
  )
  return { attempted: variants.length }
}

// ---------------------------------------------------------------------------
// Order pull
// ---------------------------------------------------------------------------

/**
 * Inserts one normalized order if it isn't already imported (de-duped on
 * the existing unique (source, external_order_id) index — see
 * 0001_init_schema.sql). Returns false without erroring if it's a repeat,
 * so pulling the same time window twice is always safe.
 */
const PICKED_UP_FULFILLMENT_STATUSES = new Set(['in_transit', 'delivered'])

/**
 * Records the order's fulfillment progress (pending/packed/in_transit/
 * delivered) as reported by the platform's own dashboard — safe to call on
 * every pull, not just the first time an order is seen, since it no-ops
 * once nothing's changed since the last call.
 */
async function syncFulfillmentInfo(
  orderId: string,
  fulfillmentInfo: NormalizedOrder['fulfillmentInfo'],
): Promise<boolean> {
  if (!fulfillmentInfo) return false
  const admin = getSupabaseAdminClient()

  // Every raw TikTok status TIKTOK_STATUS_TO_FULFILLMENT maps (adapter.ts)
  // is also one of PAID_STATUSES there — so fulfillmentInfo existing at all
  // means the order is paid on the platform's side, full stop. This runs
  // unconditionally, before the shipment-unchanged early-return below,
  // specifically to correct an order that was imported while TikTok
  // still briefly reported UNPAID (a real race at the exact moment of
  // first pull) and has been stuck reporting pending_payment ever since —
  // otherwise indistinguishable from a genuinely-unpaid order, and
  // invisible to reconcileNonTerminalOrders' status filter below because
  // of it (confirmed live on order SPD-5513, 2026-08-05: TikTok had long
  // since paid and packed it, but this app kept reporting pending_payment
  // forever, so its tracking number was never re-checked either). Once
  // corrected, a later pull can still push it on to 'shipped' below.
  const { data: orderBefore, error: orderReadError } = await admin
    .from('orders')
    .select('status')
    .eq('id', orderId)
    .single()
  if (orderReadError) throw orderReadError
  let currentStatus = orderBefore.status
  if (currentStatus === 'pending_payment') {
    await admin.from('orders').update({ status: 'paid' }).eq('id', orderId)
    currentStatus = 'paid'
  }

  const { data: shipment, error: shipmentError } = await admin
    .from('shipments')
    .select('id, status, tracking_number')
    .eq('order_id', orderId)
    .maybeSingle()
  if (shipmentError) throw shipmentError
  const shipmentUnchanged =
    shipment?.status === fulfillmentInfo.status &&
    shipment.tracking_number === fulfillmentInfo.trackingNumber

  if (!shipmentUnchanged) {
    const now = new Date().toISOString()
    const patch = {
      order_id: orderId,
      carrier: fulfillmentInfo.carrier,
      tracking_number: fulfillmentInfo.trackingNumber,
      status: fulfillmentInfo.status,
      shipped_at: fulfillmentInfo.status === 'in_transit' ? now : undefined,
      delivered_at: fulfillmentInfo.status === 'delivered' ? now : undefined,
    }
    if (shipment) {
      await admin.from('shipments').update(patch).eq('id', shipment.id)
    } else {
      await admin.from('shipments').insert(patch)
    }
  }

  // Also advance the order's own status (drives the status filter pills on
  // the admin Orders page, separate from the shipment record above) — only
  // once the courier has actually picked it up (matching the distinction
  // the seller's existing Shopify-side sync app makes: arranging shipment
  // isn't the same as being fulfilled), and only moving it forward, never
  // overwriting something further along like delivered, or a cancelled/
  // refunded/failed order.
  if (
    PICKED_UP_FULFILLMENT_STATUSES.has(fulfillmentInfo.status) &&
    STATUSES_BEFORE_SHIPPED.has(currentStatus)
  ) {
    await admin.from('orders').update({ status: 'shipped' }).eq('id', orderId)
  }

  return !shipmentUnchanged || currentStatus !== orderBefore.status
}

const PARCEL_LEFT_SHELF_SHIPMENT_STATUSES = new Set([
  'packed',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'failed',
  'returned_to_sender',
])

/** True once a marketplace order's units are in a packed parcel or with
 *  the courier — see syncPlatformCancellation. Exported for tests. */
export function parcelLeftShelf(
  orderStatus: OrderStatus,
  shipments: { status: string; shipped_at: string | null }[],
): boolean {
  if (
    orderStatus === 'packed' ||
    orderStatus === 'shipped' ||
    orderStatus === 'delivered'
  ) {
    return true
  }
  return shipments.some(
    (s) =>
      s.shipped_at !== null ||
      PARCEL_LEFT_SHELF_SHIPMENT_STATUSES.has(s.status),
  )
}

/**
 * Mirrors a marketplace-side cancellation onto an already-imported order —
 * the case syncFulfillmentInfo above never covers, since a cancelled order
 * simply stops reporting a fulfillment status rather than reporting a
 * "cancelled" one. No-ops once the order is already in a terminal state, so
 * re-pulling the same cancelled order on every cron run stays harmless.
 *
 * Restocks via restock_variant_stock every line that actually took stock
 * on import — a line whose commit failed (item already at 0, the usual
 * reason the order gets cancelled at all) is skipped via
 * order_items.stock_commit_failed while the order hasn't shipped, so no
 * phantom units appear. Unlike a
 * staff-initiated cancel of a storefront/admin order (see admin/orders.ts's
 * restockCancelledOrder), which only had stock reserved rather than
 * committed while still 'pending_payment'. A marketplace order never goes
 * through that reserve phase: importOrder's insert branch calls
 * commit_variant_stock immediately for every non-cancelled order regardless
 * of its local status. The only way this function ever runs is for an order
 * that reached that insert branch un-cancelled (a marketplace order that
 * arrives already cancelled is inserted straight to 'cancelled' status,
 * skips the stock commit entirely, and is therefore already terminal here
 * — see importOrder), so stock was always committed by the time this runs.
 */
async function syncPlatformCancellation(
  orderId: string,
  cancellationDetail: string | null,
): Promise<boolean> {
  const admin = getSupabaseAdminClient()

  const { data: order, error: orderError } = await admin
    .from('orders')
    .select('status')
    .eq('id', orderId)
    .single()
  if (orderError) throw orderError
  if (TERMINAL_ORDER_STATUSES.has(order.status)) return false

  const [
    { data: fetchedItems, error: itemsError },
    { data: missing, error: missingError },
    { data: shipments, error: shipmentsError },
  ] = await Promise.all([
    admin
      .from('order_items')
      .select('id, variant_id, quantity, stock_commit_failed')
      .eq('order_id', orderId),
    admin
      .from('order_missing_items')
      .select('order_item_id, quantity_missing')
      .eq('order_id', orderId),
    admin
      .from('shipments')
      .select('status, shipped_at')
      .eq('order_id', orderId),
  ])
  if (itemsError) throw itemsError
  if (missingError) throw missingError
  if (shipmentsError) throw shipmentsError

  // Already packed or with the courier: the units are sealed in a parcel
  // or on their way back, not on the shelf. Restocking now let the
  // storefront sell stock nobody could find (then cancelled as out of
  // stock), so hold it until staff confirm what came back (admin
  // restockReturnedParcel, which clears restock_pending_since).
  if (parcelLeftShelf(order.status, shipments)) {
    const { error: holdError } = await admin
      .from('orders')
      .update({
        status: 'cancelled',
        cancelled_at: new Date().toISOString(),
        cancellation_reason: 'platform_cancelled',
        cancellation_detail: cancellationDetail,
        restock_pending_since: new Date().toISOString(),
      })
      .eq('id', orderId)
    if (holdError) throw holdError
    return true
  }
  // Units staff recorded missing from a returned parcel (Missing Items)
  // aren't physically here, so they're never put back.
  const missingByItem = new Map(
    missing.map((m) => [m.order_item_id, m.quantity_missing]),
  )
  const items = fetchedItems
    .map((item) => ({
      ...item,
      quantity: Math.max(0, item.quantity - (missingByItem.get(item.id) ?? 0)),
    }))
    .filter((item) => item.quantity > 0)

  await Promise.all(
    items
      .filter(
        (
          item,
        ): item is {
          id: string
          variant_id: string
          quantity: number
          stock_commit_failed: boolean
        } =>
          item.variant_id !== null &&
          // Never took stock and never left the warehouse: nothing to put
          // back. Once shipped, the unit physically existed (our count was
          // just wrong) and comes back, so it's restocked as usual.
          !(item.stock_commit_failed && !SHIPPED_STATUSES.has(order.status)),
      )
      .map((item) =>
        admin.rpc('restock_variant_stock', {
          p_variant_id: item.variant_id,
          p_quantity: item.quantity,
          p_reference_type: 'order_cancel',
          p_reference_id: orderId,
        }),
      ),
  )

  const { error: updateError } = await admin
    .from('orders')
    .update({
      status: 'cancelled',
      cancelled_at: new Date().toISOString(),
      cancellation_reason: 'platform_cancelled',
      cancellation_detail: cancellationDetail,
    })
    .eq('id', orderId)
  if (updateError) throw updateError

  return true
}

async function importOrder(
  marketplace: SyncableMarketplace,
  normalized: NormalizedOrder,
  raw: Record<string, unknown>,
  existingOrderId: string | undefined,
): Promise<boolean> {
  const admin = getSupabaseAdminClient()

  if (existingOrderId) {
    if (normalized.isCancelled) {
      const cancelled = await syncPlatformCancellation(
        existingOrderId,
        normalized.cancellationDetail,
      )
      if (cancelled) {
        await logSync(marketplace, 'sync_cancellation', 'success', {
          orderId: existingOrderId,
          externalOrderId: normalized.externalOrderId,
        })
      }
      return false
    }
    await syncFulfillmentInfo(existingOrderId, normalized.fulfillmentInfo)
    return false
  }

  const email = normalized.shippingAddress.email.trim().toLowerCase() || null
  let customerId: string
  // customers_email_key enforces uniqueness on lower(email), but a plain
  // .eq('email', email) compares against the raw column case-sensitively —
  // a customer whose email happened to get stored with different casing
  // (e.g. a masked marketplace relay address imported before this
  // .toLowerCase() normalization was consistently applied everywhere) is
  // then invisible to this lookup, so every later order from that same
  // buyer hits the insert branch below and fails on the case-insensitive
  // unique constraint — forever, since the lookup never finds it to update
  // instead. Confirmed live: one TikTok order silently failed this way on
  // every sync run for 12+ days straight. ilike with escaped wildcard
  // characters matches lower(email)'s actual case-insensitive semantics
  // without a custom RPC; email addresses essentially never contain % or _,
  // but the escape keeps this an exact match rather than a pattern search
  // even if one did.
  const { data: existingCustomer, error: customerLookupError } = email
    ? await admin
        .from('customers')
        .select('id')
        .ilike('email', email.replace(/[%_]/g, '\\$&'))
        .maybeSingle()
    : { data: null, error: null }
  if (customerLookupError) throw customerLookupError

  if (existingCustomer) {
    customerId = existingCustomer.id
  } else {
    const { data: newCustomer, error: createCustomerError } = await admin
      .from('customers')
      .insert({
        email:
          email ??
          `${marketplace}-${normalized.externalOrderId}@no-email.invalid`,
        phone: normalized.shippingAddress.phone,
        full_name: normalized.shippingAddress.recipientName,
        is_guest: true,
      })
      .select('id')
      .single()
    if (createCustomerError) throw createCustomerError
    customerId = newCustomer.id
  }

  const { data: order, error: orderError } = await admin
    .from('orders')
    .insert({
      customer_id: customerId,
      // A platform can report an order as already cancelled the very first
      // time we pull it (e.g. cancelled between placement and our next sync
      // window) — import it as a record, not as an active paid/pending order.
      status: normalized.isCancelled
        ? 'cancelled'
        : normalized.isPaid
          ? 'paid'
          : 'pending_payment',
      cancelled_at: normalized.isCancelled ? new Date().toISOString() : null,
      cancellation_reason: normalized.isCancelled ? 'platform_cancelled' : null,
      cancellation_detail: normalized.isCancelled
        ? normalized.cancellationDetail
        : null,
      source: marketplace,
      external_order_id: normalized.externalOrderId,
      platform_order_data: raw,
      subtotal_cents: normalized.subtotalCents,
      discount_cents: normalized.discountCents,
      shipping_cents: normalized.shippingCents,
      total_cents: normalized.totalCents,
      platform_fees_cents:
        normalized.platformFees?.reduce((sum, f) => sum + f.amountCents, 0) ??
        0,
      platform_fee_breakdown: normalized.platformFees ?? [],
      platform_discount_cents: normalized.platformDiscountCents ?? 0,
      shipping_address: normalized.shippingAddress as unknown as Record<
        string,
        unknown
      >,
      is_cod: false,
      placed_at: normalized.placedAt,
    })
    .select('id')
    .single()
  if (orderError) throw orderError

  // Resolve each line item's marketplace SKU to one of our variants via
  // marketplace_product_mappings. Unmapped items still get inserted (so the
  // order isn't silently incomplete) with variant_id left null — staff can
  // reconcile those manually from the order detail page.
  const { data: connection } = await admin
    .from('marketplace_connections')
    .select('id')
    .eq('marketplace', marketplace)
    .maybeSingle()

  const externalVariantIds = normalized.items.map((i) => i.externalVariantId)
  const { data: mappings } = connection
    ? await admin
        .from('marketplace_product_mappings')
        .select('external_variant_id, variant_id')
        .eq('marketplace_connection_id', connection.id)
        .in('external_variant_id', externalVariantIds)
    : { data: [] }
  const variantIdByExternalId = new Map(
    (mappings ?? []).map((m) => [m.external_variant_id, m.variant_id]),
  )

  const orderItemsPayload = normalized.items.map((item) => {
    const lineTotal = item.quantity * item.unitPriceCents
    return {
      order_id: order.id,
      variant_id: variantIdByExternalId.get(item.externalVariantId) ?? null,
      external_variant_id: item.externalVariantId,
      product_name_snapshot: item.productName,
      variant_label_snapshot: item.variantLabel,
      sku_snapshot: item.externalSku ?? item.externalVariantId,
      unit_price_cents: item.unitPriceCents,
      quantity: item.quantity,
      line_subtotal_cents: lineTotal,
      line_discount_cents: 0,
      line_total_cents: lineTotal,
    }
  })
  const { error: itemsError } = await admin
    .from('order_items')
    .insert(orderItemsPayload)
  if (itemsError) throw itemsError

  await admin.from('payments').insert({
    order_id: order.id,
    provider: 'other',
    status: normalized.isPaid ? 'captured' : 'pending',
    amount_cents: normalized.totalCents,
    idempotency_key: crypto.randomUUID(),
    captured_at: normalized.isPaid ? new Date().toISOString() : null,
  })

  // The sale already happened on the platform — commit stock immediately
  // (no reserve phase, unlike storefront checkout) for every line item we
  // could resolve to a real variant. If this oversells relative to what we
  // show elsewhere, that's the known last-write-wins limitation; log it
  // rather than failing the whole import, since the order is real either way.
  // Skipped entirely for an order that's already cancelled on arrival —
  // nothing was ever actually fulfilled, so there's no stock to commit.
  if (!normalized.isCancelled) {
    for (const item of normalized.items) {
      const variantId = variantIdByExternalId.get(item.externalVariantId)
      if (!variantId) continue
      const { error: stockError } = await admin.rpc('commit_variant_stock', {
        p_variant_id: variantId,
        p_quantity: item.quantity,
      })
      if (stockError) {
        await logSync(
          marketplace,
          'commit_stock_on_import',
          'failed',
          {
            orderId: order.id,
            variantId,
            quantity: item.quantity,
          },
          getErrorMessage(stockError),
        )
        // Remember it, so cancelling this order later doesn't put back
        // stock that was never taken (see syncPlatformCancellation).
        const { error: flagError } = await admin
          .from('order_items')
          .update({ stock_commit_failed: true })
          .eq('order_id', order.id)
          .eq('variant_id', variantId)
        if (flagError) throw flagError
      }
    }
  }

  await syncFulfillmentInfo(order.id, normalized.fulfillmentInfo)

  return true
}

/**
 * Given a batch of `marketplace`'s order ids, returns the subset that
 * already exist in `orders` — one batched .in() lookup, not one per id.
 * Lets an adapter (currently just Shopee) skip a per-order enrichment
 * fetch that's only ever needed for a brand-new order: importOrder's
 * existing-order branch (above) never reads platformFees/shippingCents/
 * discountCents/platformDiscountCents at all, only isCancelled,
 * cancellationDetail, and fulfillmentInfo — none of which come from
 * Shopee's order-income lookup.
 *
 * Fails open toward correctness, not toward cost: a lookup failure returns
 * an empty Set (nothing is treated as pre-existing), so the caller falls
 * back to fetching enrichment for every order exactly as it did before
 * this existed, rather than risking a new order being imported without
 * its fee data.
 */
export async function getExistingExternalOrderIds(
  marketplace: SyncableMarketplace,
  externalOrderIds: string[],
): Promise<Set<string>> {
  if (externalOrderIds.length === 0) return new Set()
  try {
    const admin = getSupabaseAdminClient()
    const { data, error } = await admin
      .from('orders')
      .select('external_order_id')
      .eq('source', marketplace)
      .in('external_order_id', externalOrderIds)
    if (error) throw error
    return new Set(
      data
        .map((o) => o.external_order_id)
        .filter((id): id is string => id !== null),
    )
  } catch (err) {
    console.error(
      `getExistingExternalOrderIds failed for ${marketplace}, falling back to treating all orders as new:`,
      err,
    )
    return new Set()
  }
}

/**
 * Given a batch of `marketplace`'s external order ids, returns a Map of
 * external_order_id -> internal orders.id for whichever of them already
 * exist locally — one batched .in() lookup instead of importOrder running
 * its own per-order .eq().maybeSingle() existence check. Distinct from
 * getExistingExternalOrderIds above (which only needs to know existence,
 * not the internal id, and is called by the adapter before pullOrders even
 * returns) — this one feeds importOrder's own existing-order branch, which
 * needs the id to update.
 *
 * Fails open toward correctness, not toward cost, same philosophy as
 * getExistingExternalOrderIds: a lookup failure returns an empty Map (every
 * order in this pull treated as new), and
 * orders_source_external_order_id_key (0001_init_schema.sql) is what keeps
 * that safe — a genuine duplicate then fails its insert as a logged,
 * counted failure instead of silently creating a second order, exactly the
 * scenario that constraint exists to prevent.
 */
async function getExistingOrderIdsByExternalId(
  marketplace: SyncableMarketplace,
  externalOrderIds: string[],
): Promise<Map<string, string>> {
  if (externalOrderIds.length === 0) return new Map()
  try {
    const admin = getSupabaseAdminClient()
    const { data, error } = await admin
      .from('orders')
      .select('id, external_order_id')
      .eq('source', marketplace)
      .in('external_order_id', externalOrderIds)
    if (error) throw error
    return new Map(
      data
        .filter(
          (o): o is { id: string; external_order_id: string } =>
            o.external_order_id !== null,
        )
        .map((o) => [o.external_order_id, o.id]),
    )
  } catch (err) {
    console.error(
      `getExistingOrderIdsByExternalId failed for ${marketplace}, falling back to treating all orders as new:`,
      err,
    )
    return new Map()
  }
}

export async function pullOrdersForMarketplace(
  marketplace: SyncableMarketplace,
  since: Date,
): Promise<{ scanned: number; imported: number; failed: number }> {
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  const adapter = getAdapter(marketplace)
  const fresh = await ensureFreshConnection(connection)
  const rawOrders = await adapter.pullOrders(fresh, since, {
    filterExistingExternalOrderIds: (ids) =>
      getExistingExternalOrderIds(marketplace, ids),
  })

  // Normalizing is a pure, synchronous mapping (no network calls) — doing
  // it up front, one raw order at a time inside its own try/catch (a
  // malformed raw order still only fails that one order, exactly as
  // before), lets the existing-order lookup below batch every order in
  // this pull into one query instead of importOrder running its own
  // lookup once per order.
  const normalizedOrders: {
    raw: Record<string, unknown>
    normalized: NormalizedOrder
  }[] = []
  let imported = 0
  let failed = 0
  for (const raw of rawOrders) {
    try {
      normalizedOrders.push({
        raw,
        normalized: adapter.mapOrderToInternalFormat(raw),
      })
    } catch (err) {
      failed += 1
      await logSync(
        marketplace,
        'pull_orders',
        'failed',
        { raw },
        getErrorMessage(err),
      )
    }
  }

  const existingOrderIds = await getExistingOrderIdsByExternalId(
    marketplace,
    normalizedOrders.map((o) => o.normalized.externalOrderId),
  )

  for (const { raw, normalized } of normalizedOrders) {
    try {
      const wasImported = await importOrder(
        marketplace,
        normalized,
        raw,
        existingOrderIds.get(normalized.externalOrderId),
      )
      if (wasImported) imported += 1
    } catch (err) {
      failed += 1
      await logSync(
        marketplace,
        'pull_orders',
        'failed',
        { raw },
        getErrorMessage(err),
      )
    }
  }

  await logSync(marketplace, 'pull_orders', 'success', {
    scanned: rawOrders.length,
    imported,
    failed,
  })

  return { scanned: rawOrders.length, imported, failed }
}

const RECONCILIATION_TRACKED_STATUSES: OrderStatus[] = [
  'paid',
  'processing',
  'packed',
]
const RECONCILE_BATCH_SIZE = 50

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size)
    out.push(items.slice(i, i + size))
  return out
}

/**
 * Re-checks every non-terminal order for `marketplace` directly against the
 * platform's live order-by-id data, independent of pullOrders' update_time
 * window. Exists because that window-based sync has been observed (TikTok
 * Shop, 2026-08-04) to silently miss real changes — a tracking number
 * attached well after collection was arranged, and a platform-side
 * auto-cancellation — for hours to weeks, despite the regular pull running
 * cleanly the whole time and nominally covering that period. Skips
 * marketplaces whose adapter doesn't implement pullOrdersByIds (this gap
 * hasn't been observed there, so there's nothing to reconcile against yet).
 * Safe to run on every call: syncFulfillmentInfo/syncPlatformCancellation
 * both no-op once local state already matches the platform's.
 */
export async function reconcileNonTerminalOrders(
  marketplace: SyncableMarketplace,
): Promise<{ scanned: number; updated: number; failed: number }> {
  const adapter = getAdapter(marketplace)
  if (!adapter.pullOrdersByIds) {
    return { scanned: 0, updated: 0, failed: 0 }
  }

  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)
  const fresh = await ensureFreshConnection(connection)

  const admin = getSupabaseAdminClient()
  const { data: orders, error } = await admin
    .from('orders')
    .select('id, external_order_id')
    .eq('source', marketplace)
    .not('external_order_id', 'is', null)
    .in('status', RECONCILIATION_TRACKED_STATUSES)
  if (error) throw error

  const byExternalId = new Map(orders.map((o) => [o.external_order_id, o.id]))
  let updated = 0
  let failed = 0

  for (const batch of chunk(
    orders.map((o) => o.external_order_id),
    RECONCILE_BATCH_SIZE,
  )) {
    let rawOrders: Record<string, unknown>[]
    try {
      rawOrders = await adapter.pullOrdersByIds(fresh, batch)
    } catch (err) {
      failed += batch.length
      await logSync(
        marketplace,
        'reconcile_stale_orders',
        'failed',
        { batch },
        getErrorMessage(err),
      )
      continue
    }

    for (const raw of rawOrders) {
      let orderId: string | undefined
      try {
        const normalized = adapter.mapOrderToInternalFormat(raw)
        orderId = byExternalId.get(normalized.externalOrderId)
        if (!orderId) continue

        const changed = normalized.isCancelled
          ? await syncPlatformCancellation(
              orderId,
              normalized.cancellationDetail,
            )
          : await syncFulfillmentInfo(orderId, normalized.fulfillmentInfo)
        if (changed) updated += 1
      } catch (err) {
        failed += 1
        await logSync(
          marketplace,
          'reconcile_stale_orders',
          'failed',
          { orderId, raw },
          getErrorMessage(err),
        )
      }
    }
  }

  await logSync(marketplace, 'reconcile_stale_orders', 'success', {
    scanned: orders.length,
    updated,
    failed,
  })

  return { scanned: orders.length, updated, failed }
}

const PLATFORM_FEES_RECONCILE_LOOKBACK_DAYS = 30

/**
 * Re-fetches the fee/tax breakdown for every recent order of `marketplace`,
 * independent of pullOrders' first-import-only fetch. Exists because a
 * platform's payout calculation isn't necessarily finalized all at once —
 * confirmed live on Shopee: an order's commission/service/transaction fee
 * and withholding tax were all present the same day it was placed, but its
 * "Ads Sales Top Up Fee" line only appeared in Shopee's own seller-center
 * payment info the next day, after our one-shot fetch had already run and
 * been discarded (the existing-order branch of importOrder never reads
 * platformFees at all). 30 days comfortably covers that kind of lag without
 * meaningfully adding to API call volume — confirmed live at ~370 Shopee
 * orders/30 days for this shop, trivial next to Shopee's rate limits.
 * Skips marketplaces whose adapter doesn't implement refreshPlatformFees
 * (no fee/payout breakdown to reconcile there at all).
 */
export async function reconcilePlatformFees(
  marketplace: SyncableMarketplace,
): Promise<{ scanned: number; updated: number; failed: number }> {
  const adapter = getAdapter(marketplace)
  if (!adapter.refreshPlatformFees) {
    return { scanned: 0, updated: 0, failed: 0 }
  }

  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)
  const fresh = await ensureFreshConnection(connection)

  const admin = getSupabaseAdminClient()
  const since = new Date(
    Date.now() - PLATFORM_FEES_RECONCILE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString()
  const { data: orders, error } = await admin
    .from('orders')
    .select(
      'id, external_order_id, platform_fees_cents, platform_fee_breakdown',
    )
    .eq('source', marketplace)
    .not('external_order_id', 'is', null)
    .gte('placed_at', since)
  if (error) throw error

  let updated = 0
  let failed = 0

  for (const order of orders) {
    try {
      const fees = await adapter.refreshPlatformFees(
        fresh,
        order.external_order_id,
      )
      // null means "platform hasn't calculated a payout yet" — leave
      // whatever's already stored untouched rather than wiping it to empty.
      if (!fees) continue

      const newTotal = fees.reduce((sum, f) => sum + f.amountCents, 0)
      const unchanged =
        newTotal === order.platform_fees_cents &&
        JSON.stringify(fees) === JSON.stringify(order.platform_fee_breakdown)
      if (unchanged) continue

      const { error: updateError } = await admin
        .from('orders')
        .update({ platform_fees_cents: newTotal, platform_fee_breakdown: fees })
        .eq('id', order.id)
      if (updateError) throw updateError
      updated += 1
    } catch (err) {
      failed += 1
      await logSync(
        marketplace,
        'reconcile_platform_fees',
        'failed',
        { orderId: order.id },
        getErrorMessage(err),
      )
    }
  }

  await logSync(marketplace, 'reconcile_platform_fees', 'success', {
    scanned: orders.length,
    updated,
    failed,
  })

  return { scanned: orders.length, updated, failed }
}

// ---------------------------------------------------------------------------
// Return pull
// ---------------------------------------------------------------------------

/**
 * Applies one normalized return line item to our returns table — inserting
 * it the first time we see it, updating status/refund amount on repeat
 * pulls otherwise (de-duped on returns.external_return_id's unique index).
 * Physical receipt/restocking is confirmed separately by staff; a refund
 * notification alone never adds inventory.
 *
 * A partial return (some but not all of an order's items) deliberately
 * doesn't touch the parent order's own status — orders.status = 'refunded'
 * would incorrectly read as the *whole* order being refunded. The returns
 * table (already what the Cancelled/Returns analytics and customer stats
 * read from — see admin/analytics.ts, admin/customers.ts) is the source of
 * truth for what actually came back.
 */
interface ExistingOrderForReturn {
  id: string
  customer_id: string
}
interface OrderItemForReturn {
  id: string
  variant_id: string | null
  sku_snapshot: string | null
  external_variant_id: string | null
  quantity: number
}
interface ExistingReturnRow {
  id: string
  status: string
}

async function importReturn(
  marketplace: SyncableMarketplace,
  ret: NormalizedReturn,
  order: ExistingOrderForReturn | undefined,
  orderItems: OrderItemForReturn[] | undefined,
  existing: ExistingReturnRow | undefined,
): Promise<void> {
  const admin = getSupabaseAdminClient()

  // The order hasn't been imported locally yet (older than the order pull's
  // own lookback window, for instance) — nothing to attach this return to
  // yet. Safe to skip: the next returns pull (update_time_ge-filtered, so
  // it keeps re-seeing this same return) will attach it correctly once the
  // order catches up.
  if (!order) return

  // Matches on either external_variant_id or the sku_snapshot fallback,
  // and only commits to a match that's unambiguous — a repeated SKU across
  // several line items (e.g. two of the same size ordered separately)
  // must never guess which physical unit came back. orderItems/existing are
  // pre-fetched in bulk by prefetchReturnLookups for the whole pull batch,
  // not queried per-return — see that function's own comment for why.
  const items = orderItems ?? []
  const directMatches = items.filter(
    (item) =>
      item.external_variant_id === ret.externalVariantId ||
      item.sku_snapshot === ret.externalVariantId,
  )
  let matchedItem =
    directMatches.length === 1 && directMatches[0].quantity >= ret.quantity
      ? directMatches[0]
      : null
  if (!matchedItem && directMatches.length === 0) {
    const { data: connection } = await admin
      .from('marketplace_connections')
      .select('id')
      .eq('marketplace', marketplace)
      .maybeSingle()
    if (connection) {
      const { data: mapping } = await admin
        .from('marketplace_product_mappings')
        .select('variant_id')
        .eq('marketplace_connection_id', connection.id)
        .eq('external_variant_id', ret.externalVariantId)
        .maybeSingle()
      const candidates = items.filter(
        (item) =>
          item.variant_id === mapping?.variant_id &&
          item.quantity >= ret.quantity,
      )
      // Repeated platform lines require reconciliation; never guess which unit returned.
      if (candidates.length === 1) matchedItem = candidates[0]
    }
  }

  const payload = {
    order_id: order.id,
    order_item_id: matchedItem?.id ?? null,
    customer_id: order.customer_id,
    reason: ret.reason,
    status: ret.status,
    quantity: ret.quantity,
    refund_amount_cents: ret.refundAmountCents,
    requested_at: ret.requestedAt,
    // Stamped only when the return first reaches a final status: a later
    // re-pull of an already-final return keeps the original date, which
    // the admin Returned Items checklist uses as the "came back" day.
    ...(existing?.status === ret.status
      ? {}
      : {
          resolved_at:
            ret.status === 'refunded' || ret.status === 'rejected'
              ? (ret.resolvedAt ?? new Date().toISOString())
              : null,
        }),
    external_return_id: ret.externalReturnId,
    // Only written when the platform gives one, so a later pull without
    // it never wipes a tracking number we already have.
    ...(ret.returnTrackingNumber
      ? {
          return_tracking_number: ret.returnTrackingNumber,
          return_carrier: ret.returnCarrier ?? null,
        }
      : {}),
  }

  if (existing) {
    const { error } = await admin
      .from('returns')
      .update(payload)
      .eq('id', existing.id)
    if (error) throw error
  } else {
    const { error } = await admin
      .from('returns')
      .insert(payload)
      .select('id')
      .single()
    if (error) throw error
  }

  // Refund completion is not evidence of physical receipt/resellability.
  // Staff confirm received goods through receive_return, which restocks once.
}

/**
 * Batches the three per-return lookups importReturn used to run once per
 * return (order-by-external-id, order_items-by-order-id, returns-by-
 * external-id) into one query each. Unlike getExistingOrderIdsByExternalId
 * above, this deliberately does NOT fail open on error: the existing-return
 * lookup is what stops an already-refunded return from being restocked
 * again on a repeat pull, and a fail-open empty result there would read as
 * "never seen before" and risk a double restock — worse than the cost this
 * batching is meant to save. A failure here is instead caught by the caller
 * (pullReturnsForMarketplace), which fails the whole batch and lets the
 * next scheduled pull retry it, since nothing will have been written yet.
 */
async function prefetchReturnLookups(
  marketplace: SyncableMarketplace,
  externalOrderIds: string[],
  externalReturnIds: string[],
): Promise<{
  orderByExternalId: Map<string, ExistingOrderForReturn>
  itemsByOrderId: Map<string, OrderItemForReturn[]>
  existingByExternalId: Map<string, ExistingReturnRow>
}> {
  const admin = getSupabaseAdminClient()

  const orderByExternalId = new Map<string, ExistingOrderForReturn>()
  if (externalOrderIds.length > 0) {
    const { data: orders, error: ordersError } = await admin
      .from('orders')
      .select('id, external_order_id, customer_id')
      .eq('source', marketplace)
      .in('external_order_id', externalOrderIds)
    if (ordersError) throw ordersError
    for (const o of orders) {
      if (o.external_order_id === null) continue
      orderByExternalId.set(o.external_order_id, {
        id: o.id,
        customer_id: o.customer_id,
      })
    }
  }

  const itemsByOrderId = new Map<string, OrderItemForReturn[]>()
  const orderIds = Array.from(
    new Set(Array.from(orderByExternalId.values(), (o) => o.id)),
  )
  if (orderIds.length > 0) {
    const { data: items, error: itemsError } = await admin
      .from('order_items')
      .select(
        'id, order_id, variant_id, sku_snapshot, external_variant_id, quantity',
      )
      .in('order_id', orderIds)
    if (itemsError) throw itemsError
    for (const item of items) {
      const list = itemsByOrderId.get(item.order_id) ?? []
      list.push(item)
      itemsByOrderId.set(item.order_id, list)
    }
  }

  const existingByExternalId = new Map<string, ExistingReturnRow>()
  if (externalReturnIds.length > 0) {
    const { data: returns, error: returnsError } = await admin
      .from('returns')
      .select('id, external_return_id, status')
      .in('external_return_id', externalReturnIds)
    if (returnsError) throw returnsError
    for (const r of returns) {
      if (r.external_return_id === null) continue
      existingByExternalId.set(r.external_return_id, {
        id: r.id,
        status: r.status,
      })
    }
  }

  return { orderByExternalId, itemsByOrderId, existingByExternalId }
}

export async function pullReturnsForMarketplace(
  marketplace: SyncableMarketplace,
  since: Date,
): Promise<{ scanned: number; processed: number; failed: number }> {
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  const adapter = getAdapter(marketplace)
  const fresh = await ensureFreshConnection(connection)
  const rawReturns = await adapter.pullReturns(fresh, since)

  // Gathers the ids this pull's three lookups need to batch.
  // mapReturnToInternalFormat is pure/synchronous (no network calls), so
  // calling it here as well as in the main loop below costs nothing but
  // CPU; a raw return that fails to map contributes no ids here and fails
  // again (counted, logged) in the main loop exactly as it did before
  // batching existed.
  const externalOrderIds = new Set<string>()
  const externalReturnIds = new Set<string>()
  for (const raw of rawReturns) {
    try {
      for (const normalized of adapter.mapReturnToInternalFormat(raw)) {
        externalOrderIds.add(normalized.externalOrderId)
        externalReturnIds.add(normalized.externalReturnId)
      }
    } catch {
      // Re-thrown and counted in the main loop below.
    }
  }

  let lookups: Awaited<ReturnType<typeof prefetchReturnLookups>>
  try {
    lookups = await prefetchReturnLookups(
      marketplace,
      Array.from(externalOrderIds),
      Array.from(externalReturnIds),
    )
  } catch (err) {
    // None of this pull's returns have been written yet — safe to fail the
    // whole batch and let the next scheduled pull retry it from scratch,
    // same outcome as every one of these returns' own query failing
    // individually would have produced before this batching existed.
    await logSync(
      marketplace,
      'pull_returns',
      'failed',
      { batchPrefetchFailed: true, scanned: rawReturns.length },
      getErrorMessage(err),
    )
    return {
      scanned: rawReturns.length,
      processed: 0,
      failed: rawReturns.length,
    }
  }
  const { orderByExternalId, itemsByOrderId, existingByExternalId } = lookups

  let processed = 0
  let failed = 0
  for (const raw of rawReturns) {
    try {
      const normalizedList = adapter.mapReturnToInternalFormat(raw)
      for (const normalized of normalizedList) {
        const order = orderByExternalId.get(normalized.externalOrderId)
        await importReturn(
          marketplace,
          normalized,
          order,
          order ? itemsByOrderId.get(order.id) : undefined,
          existingByExternalId.get(normalized.externalReturnId),
        )
      }
      processed += 1
    } catch (err) {
      failed += 1
      await logSync(
        marketplace,
        'pull_returns',
        'failed',
        { raw },
        getErrorMessage(err),
      )
    }
  }

  await logSync(marketplace, 'pull_returns', 'success', {
    scanned: rawReturns.length,
    processed,
    failed,
  })

  return { scanned: rawReturns.length, processed, failed }
}

// ---------------------------------------------------------------------------
// Product creation — creating a brand-new listing on a channel, as opposed to
// pushInventoryFor* above which only update stock on an already-linked one.
// ---------------------------------------------------------------------------

export async function listCategoriesForMarketplace(
  marketplace: MarketplaceName,
  query: string,
): Promise<MarketplaceCategory[]> {
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)
  const adapter = getAdapter(marketplace)
  const fresh = await ensureFreshConnection(connection)
  return adapter.listCategories(fresh, query)
}

export async function getCategoryAttributesForMarketplace(
  marketplace: MarketplaceName,
  categoryId: string,
): Promise<MarketplaceCategoryAttribute[]> {
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)
  const adapter = getAdapter(marketplace)
  const fresh = await ensureFreshConnection(connection)
  return adapter.getCategoryAttributes(fresh, categoryId)
}

export async function pushNewProductToMarketplace(
  marketplace: MarketplaceName,
  productId: string,
  categoryId: string,
  attributeValues: MarketplaceCategoryAttributeAnswer[],
): Promise<{ externalProductId: string }> {
  const admin = getSupabaseAdminClient()
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  const { data: product, error: productError } = await admin
    .from('products')
    .select('id, name, description, images')
    .eq('id', productId)
    .single()
  if (productError) throw productError

  const { data: variants, error: variantsError } = await admin
    .from('product_variants')
    .select(
      'id, sku, size, color, style, price_cents, inventory(quantity_available)',
    )
    .eq('product_id', productId)
    .eq('is_active', true)
    // Without this, Postgres returns variants in whatever order it feels
    // like — not the S/M/L/XL arrangement staff drag-and-drop into on the
    // product edit page (see reorderVariants/getProductById's own
    // `.order('sort_order', ...)`) — and that raw order is exactly what
    // ends up as the sku list on the marketplace listing (confirmed on
    // TikTok Shop's buyer-facing size picker showing e.g. XL, L, S, 3XL,
    // 2XL, M). The staff's own arrangement is the source of truth
    // everywhere it's displayed, not a re-derived size sort.
    .order('sort_order')
  if (variantsError) throw variantsError
  if (variants.length === 0) {
    throw new Error('This product has no active variants to push.')
  }
  // A duplicated product's variants start with a blank SKU (see
  // duplicateProduct) until staff fill in a real one — catch that here
  // with a clear message instead of letting Shopee/TikTok reject the push
  // with a confusing raw API error over a missing seller_sku field.
  const missingSku = variants.filter((v) => !v.sku)
  if (missingSku.length > 0) {
    throw new Error(
      `${missingSku.length} variant${missingSku.length === 1 ? '' : 's'} still need${missingSku.length === 1 ? 's' : ''} a SKU before this product can be pushed.`,
    )
  }

  const adapter = getAdapter(marketplace)
  const fresh = await ensureFreshConnection(connection)

  try {
    const result = await adapter.createProduct(fresh, {
      name: product.name,
      description: product.description ?? '',
      images: product.images,
      categoryId,
      attributeValues,
      variants: variants.map((v) => ({
        variantId: v.id,
        // Guaranteed non-null by the missingSku check above.
        sku: v.sku!,
        size: v.size,
        color: v.color,
        style: v.style,
        priceCents: v.price_cents,
        quantityAvailable: applyStockBuffer(
          v.inventory[0]?.quantity_available ?? 0,
        ),
      })),
    })

    const skuByVariantId = new Map(variants.map((v) => [v.id, v.sku]))
    const mappedVariants = result.variants.filter((v) => v.externalVariantId)
    // adapter.createProduct resolving zero external variant ids (every
    // variant left with an empty externalVariantId) means the listing was
    // created on the marketplace but nothing got linked locally — upserting
    // an empty mapping list would be a silent no-op, and logging this as
    // 'success' below would hide a listing that's now live on the
    // marketplace with no local mapping, no inventory sync, no price sync.
    // Surface it as a failure instead so staff see it and can retry/
    // reconnect via "Connect existing" using the externalProductId above.
    if (mappedVariants.length === 0) {
      throw new Error(
        `"${product.name}" was created on ${marketplace} (external id ${result.externalProductId}) but none of its variants could be matched — use "Connect existing" with that id to link it.`,
      )
    }
    await upsertVariantMappings(
      admin,
      connection.id,
      mappedVariants.map((v) => ({
        variantId: v.variantId,
        externalVariantId: v.externalVariantId,
        externalSku: skuByVariantId.get(v.variantId) ?? null,
        externalProductId: result.externalProductId,
      })),
      'synced',
    )

    await logSync(marketplace, 'push_new_product', 'success', {
      productId,
      externalProductId: result.externalProductId,
      variantCount: result.variants.length,
    })
    return { externalProductId: result.externalProductId }
  } catch (err) {
    await logSync(
      marketplace,
      'push_new_product',
      'failed',
      { productId, categoryId },
      getErrorMessage(err),
    )
    throw err
  }
}

// ---------------------------------------------------------------------------
// Fulfillment status push
// ---------------------------------------------------------------------------

const FULFILLMENT_PUSH_STATUS: Partial<
  Record<string, 'shipped' | 'delivered'>
> = {
  in_transit: 'shipped',
  delivered: 'delivered',
}

/**
 * Tells the order's originating channel (if it came from one, and is still
 * connected) that it's shipped/delivered, so the platform doesn't keep
 * showing "unfulfilled" forever. Called after every shipment update (see
 * admin/orders.ts's upsertShipment); no-ops quietly for storefront/admin
 * orders or shipment statuses that aren't shipped/delivered yet, since
 * there's nothing meaningful to tell the platform before then.
 */
export async function pushFulfillmentUpdate(orderId: string): Promise<void> {
  const admin = getSupabaseAdminClient()

  const { data: order, error } = await admin
    .from('orders')
    .select('source, external_order_id')
    .eq('id', orderId)
    .single()
  if (error) throw error

  if (order.source === 'storefront' || order.source === 'admin') return
  if (!order.external_order_id) return
  if (!IMPLEMENTED_MARKETPLACES.includes(order.source)) return
  const marketplace = order.source

  const { data: shipment, error: shipmentError } = await admin
    .from('shipments')
    .select('carrier, tracking_number, status')
    .eq('order_id', orderId)
    .maybeSingle()
  if (shipmentError) throw shipmentError
  if (!shipment) return

  const pushStatus = FULFILLMENT_PUSH_STATUS[shipment.status]
  if (!pushStatus) return

  const connection = await getActiveConnection(marketplace)
  if (!connection) return

  const adapter = getAdapter(marketplace)
  try {
    const fresh = await ensureFreshConnection(connection)
    await adapter.updateFulfillment(fresh, {
      externalOrderId: order.external_order_id,
      carrier: shipment.carrier,
      trackingNumber: shipment.tracking_number,
      status: pushStatus,
    })
    await logSync(marketplace, 'push_fulfillment', 'success', {
      orderId,
      status: pushStatus,
    })
  } catch (err) {
    await logSync(
      marketplace,
      'push_fulfillment',
      'failed',
      { orderId, status: pushStatus },
      getErrorMessage(err),
    )
    throw err
  }
}

// ---------------------------------------------------------------------------
// Connecting to an already-existing listing (as opposed to createProduct
// above, which makes a brand-new one). Requires an exact match — same
// product title, same variant option values including letter case — the
// same rule the seller's existing Shopify-side sync app enforces, so a
// listing never gets silently connected to the wrong product.
// ---------------------------------------------------------------------------

function variantOptionValues(v: {
  size: string | null
  color: string | null
  style: string | null
}): string[] {
  return [v.size, v.color, v.style].filter((x): x is string => Boolean(x))
}

function optionValuesMatch(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const sortedA = [...a].sort()
  const sortedB = [...b].sort()
  return sortedA.every((value, i) => value === sortedB[i])
}

async function upsertVariantMappings(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  connectionId: string,
  matches: {
    variantId: string
    externalVariantId: string
    externalSku: string | null
    externalProductId: string
  }[],
  syncStatus: 'pending' | 'synced' = 'pending',
): Promise<void> {
  const now = new Date().toISOString()
  for (const m of matches) {
    // A relisted product gets a brand-new external_variant_id, so the
    // upsert below (keyed on external_variant_id, matching the table's
    // unique constraint) can't find the prior row for this variant to
    // replace — it would insert a second row instead, leaving the old one
    // pointing at the now-dead listing and silently failing every push
    // forever. Confirmed live: TikTok Shop relisted "Spades Savage Instinct
    // Boxy Crop Teee" under a new product id, the old mapping row was never
    // cleared, and every inventory push to it errored with TikTok's
    // "product must be DRAFT/PENDING/ACTIVATE/..." status check. Clear any
    // other row for this (connection, variant) pair before writing the new one.
    const { error: staleError } = await admin
      .from('marketplace_product_mappings')
      .delete()
      .eq('marketplace_connection_id', connectionId)
      .eq('variant_id', m.variantId)
      .neq('external_variant_id', m.externalVariantId)
    if (staleError) throw staleError

    const { error } = await admin.from('marketplace_product_mappings').upsert(
      {
        marketplace_connection_id: connectionId,
        variant_id: m.variantId,
        external_variant_id: m.externalVariantId,
        external_sku: m.externalSku,
        external_product_id: m.externalProductId,
        sync_status: syncStatus,
        last_synced_at: now,
      },
      { onConflict: 'marketplace_connection_id,external_variant_id' },
    )
    if (error) throw error
  }
}

interface UnlinkedProduct {
  id: string
  name: string
  variants: { id: string; sku: string | null }[]
}

/**
 * Local active products that don't have a single mapped variant yet for
 * this connection — the candidate pool both auto-connect modes (by title,
 * by SKU) draw from. A mapping missing external_product_id doesn't count
 * as linked here even though the row exists — it was created before TikTok
 * product ids were tracked (or a push never got that far), so its product
 * can't have its inventory pushed at all until it's reconnected. Re-running
 * either auto-connect mode replaces that same row rather than duplicating it
 * — upsertVariantMappings clears any prior row for the (connection, variant)
 * pair before writing, since the upsert itself is keyed on external_variant_id.
 */
async function getUnlinkedProducts(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  connectionId: string,
): Promise<UnlinkedProduct[]> {
  const mappings = await fetchAllRows((offset) =>
    admin
      .from('marketplace_product_mappings')
      .select('variant_id, external_product_id')
      .eq('marketplace_connection_id', connectionId)
      .order('id')
      .range(offset, offset + 999),
  )
  const linkedVariantIds = new Set(
    mappings.filter((m) => m.external_product_id).map((m) => m.variant_id),
  )

  const variants = await fetchAllRows((offset) =>
    admin
      .from('product_variants')
      .select('id, sku, product_id, product:products(id, name)')
      .eq('is_active', true)
      .order('id')
      .range(offset, offset + 999),
  )

  const linkedProductIds = new Set(
    variants.filter((v) => linkedVariantIds.has(v.id)).map((v) => v.product_id),
  )

  const byProduct = new Map<string, UnlinkedProduct>()
  for (const v of variants) {
    if (linkedProductIds.has(v.product_id)) continue
    const existing = byProduct.get(v.product_id)
    if (existing) {
      existing.variants.push({ id: v.id, sku: v.sku })
    } else {
      byProduct.set(v.product_id, {
        id: v.product_id,
        name: v.product.name,
        variants: [{ id: v.id, sku: v.sku }],
      })
    }
  }
  return Array.from(byProduct.values())
}

export async function connectExistingProductToMarketplace(
  marketplace: MarketplaceName,
  productId: string,
  externalProductId: string,
): Promise<{ connectedVariants: number; unmatchedVariants: string[] }> {
  const admin = getSupabaseAdminClient()
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  const { data: product, error: productError } = await admin
    .from('products')
    .select('id, name')
    .eq('id', productId)
    .single()
  if (productError) throw productError

  const { data: variants, error: variantsError } = await admin
    .from('product_variants')
    .select('id, sku, size, color, style')
    .eq('product_id', productId)
    .eq('is_active', true)
  if (variantsError) throw variantsError
  if (variants.length === 0) {
    throw new Error('This product has no active variants to connect.')
  }

  const adapter = getAdapter(marketplace)
  const fresh = await ensureFreshConnection(connection)

  try {
    const remote = await adapter.getProductByExternalId(
      fresh,
      externalProductId,
    )

    if (remote.name !== product.name) {
      throw new Error(
        `Title doesn't match exactly — ours: "${product.name}", theirs: "${remote.name}".`,
      )
    }

    const usedExternalIds = new Set<string>()
    const matches: {
      variantId: string
      externalVariantId: string
      externalSku: string | null
      externalProductId: string
    }[] = []
    const unmatched: string[] = []

    for (const v of variants) {
      const ourValues = variantOptionValues(v)
      const match = remote.variants.find(
        (rv) =>
          !usedExternalIds.has(rv.externalVariantId) &&
          optionValuesMatch(ourValues, rv.optionValues),
      )
      if (!match) {
        const caseInsensitiveMatch = remote.variants.find((rv) =>
          optionValuesMatch(
            ourValues.map((x) => x.toLowerCase()),
            rv.optionValues.map((x) => x.toLowerCase()),
          ),
        )
        unmatched.push(
          caseInsensitiveMatch
            ? `${v.sku ?? '(no SKU)'} (${ourValues.join('/')}) — theirs is "${caseInsensitiveMatch.optionValues.join('/')}", letter case must match exactly`
            : `${v.sku ?? '(no SKU)'} (${ourValues.join('/') || 'no options'}) — no matching variant found`,
        )
        continue
      }
      usedExternalIds.add(match.externalVariantId)
      matches.push({
        variantId: v.id,
        externalVariantId: match.externalVariantId,
        externalSku: match.externalSku,
        externalProductId,
      })
    }

    // A variant with no counterpart on the listing (e.g. a size never
    // added there) no longer blocks the *other* variants that do match —
    // only refuse outright if nothing matched at all, since there'd be
    // nothing useful to connect. Whatever's unmatched is still reported so
    // staff can see it needs manual attention (add the missing size on
    // the marketplace's own dashboard, or confirm it's not meant to be
    // sold there).
    if (matches.length === 0) {
      throw new Error(`Variant mismatch: ${unmatched.join('; ')}`)
    }

    await upsertVariantMappings(admin, connection.id, matches)

    // Deliberately doesn't push inventory here — connecting only links the
    // product; inventory sync is a separate, explicit opt-in per channel
    // (see pushOneMapping's comment on why).

    await logSync(marketplace, 'connect_existing_product', 'success', {
      productId,
      externalProductId,
      connectedVariants: matches.length,
      unmatchedVariants: unmatched,
    })
    return { connectedVariants: matches.length, unmatchedVariants: unmatched }
  } catch (err) {
    await logSync(
      marketplace,
      'connect_existing_product',
      'failed',
      { productId, externalProductId },
      getErrorMessage(err),
    )
    throw err
  }
}

export interface RevalidateMappingsResult {
  checked: number
  fixed: {
    productId: string
    productName: string
    externalProductId: string
    connectedVariants: number
    unmatchedVariants: string[]
  }[]
  failed: { productId: string; productName: string; reason: string }[]
}

/**
 * Re-matches every already-linked product's variant mappings against the
 * marketplace's CURRENT listing data, overwriting any stale external
 * variant id. A listing's model/variant ids can change if its variants get
 * edited or recreated on the marketplace's own side after the original
 * connection — pushOneMapping's update call still succeeds against a
 * stale id (the platform just accepts a write to whatever that id now is,
 * or silently no-ops if it no longer exists), so this kind of drift never
 * surfaces as a sync error on its own; it just shows up as stock quietly
 * never updating for that product. Reuses
 * connectExistingProductToMarketplace's exact-match logic per product
 * (same external_product_id already on file, no need to re-paste it), so
 * a product whose title/variants have drifted too far to safely re-match
 * is reported in `failed` rather than guessed at.
 */
export async function revalidateAllMappedProducts(
  marketplace: MarketplaceName,
): Promise<RevalidateMappingsResult> {
  const admin = getSupabaseAdminClient()
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  // Paginated — PostgREST caps an unpaginated response at 1000 rows (see
  // listProductSyncStatus's identical pagination for the same reason).
  const PAGE_SIZE = 1000
  const mappings: { variant_id: string; external_product_id: string | null }[] =
    []
  for (let page = 0; ; page++) {
    const { data: batch, error } = await admin
      .from('marketplace_product_mappings')
      .select('variant_id, external_product_id')
      .eq('marketplace_connection_id', connection.id)
      .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)
    if (error) throw error
    mappings.push(...batch)
    if (batch.length < PAGE_SIZE) break
  }

  // Fetches every variant (not filtered by `.in('id', variantIds)`) — a
  // large id list serialized into the request URL is exactly what broke
  // the orders page with a 414 earlier (see migration 0048's has_shipment
  // column), and the same shape here (hundreds of UUIDs joined into one
  // filter) gets rejected by Supabase's edge with a plain-text "Bad
  // Request" body before PostgREST even runs — no error detail, just a
  // request that never completes. Paginating over the whole table and
  // matching in memory (via the Map below) avoids ever building that
  // oversized filter.
  const variants: { id: string; product: { id: string; name: string } }[] = []
  for (let page = 0; ; page++) {
    const { data: batch, error } = await admin
      .from('product_variants')
      .select('id, product:products(id, name)')
      .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)
    if (error) throw error
    variants.push(...batch)
    if (batch.length < PAGE_SIZE) break
  }
  const productByVariantId = new Map(variants.map((v) => [v.id, v.product]))

  const pairs = new Map<
    string,
    { productId: string; productName: string; externalProductId: string }
  >()
  for (const m of mappings) {
    const product = productByVariantId.get(m.variant_id)
    if (!product || !m.external_product_id) continue
    pairs.set(`${product.id}:${m.external_product_id}`, {
      productId: product.id,
      productName: product.name,
      externalProductId: m.external_product_id,
    })
  }

  const result: RevalidateMappingsResult = {
    checked: pairs.size,
    fixed: [],
    failed: [],
  }

  const outcomes = await mapWithConcurrency(
    Array.from(pairs.values()),
    DETAIL_FETCH_CONCURRENCY,
    async (pair) => {
      try {
        const connectResult = await connectExistingProductToMarketplace(
          marketplace,
          pair.productId,
          pair.externalProductId,
        )
        return {
          fixed: {
            productId: pair.productId,
            productName: pair.productName,
            externalProductId: pair.externalProductId,
            connectedVariants: connectResult.connectedVariants,
            unmatchedVariants: connectResult.unmatchedVariants,
          },
        }
      } catch (err) {
        return {
          failed: {
            productId: pair.productId,
            productName: pair.productName,
            reason: getErrorMessage(err),
          },
        }
      }
    },
  )

  for (const outcome of outcomes) {
    if (outcome.fixed) result.fixed.push(outcome.fixed)
    else if (outcome.failed) result.failed.push(outcome.failed)
  }

  await logSync(marketplace, 'revalidate_mappings', 'success', {
    checked: result.checked,
    fixed: result.fixed.length,
    failed: result.failed.length,
  })

  return result
}

/**
 * Same repair as revalidateAllMappedProducts, scoped to one already-linked
 * product — for staff who only want to fix (and re-price/re-stock) a single
 * drifted product without re-checking the entire catalog. No-ops (returns
 * an empty result) for a product that isn't mapped at all yet — that's a
 * "Connect existing"/"Push to marketplace" case, not a revalidate one.
 */
export async function revalidateMapping(
  marketplace: MarketplaceName,
  productId: string,
): Promise<RevalidateMappingsResult> {
  const admin = getSupabaseAdminClient()
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  const { data: product, error: productError } = await admin
    .from('products')
    .select('id, name')
    .eq('id', productId)
    .single()
  if (productError) throw productError

  const { data: variants, error: variantsError } = await admin
    .from('product_variants')
    .select('id')
    .eq('product_id', productId)
  if (variantsError) throw variantsError
  const variantIds = variants.map((v) => v.id)

  const result: RevalidateMappingsResult = { checked: 0, fixed: [], failed: [] }
  if (variantIds.length === 0) return result

  const { data: mappings, error: mappingsError } = await admin
    .from('marketplace_product_mappings')
    .select('external_product_id')
    .eq('marketplace_connection_id', connection.id)
    .in('variant_id', variantIds)
  if (mappingsError) throw mappingsError

  const externalProductIds = Array.from(
    new Set(
      mappings
        .map((m) => m.external_product_id)
        .filter((id): id is string => id !== null),
    ),
  )
  result.checked = externalProductIds.length
  if (externalProductIds.length === 0) return result

  for (const externalProductId of externalProductIds) {
    try {
      const connectResult = await connectExistingProductToMarketplace(
        marketplace,
        productId,
        externalProductId,
      )
      result.fixed.push({
        productId,
        productName: product.name,
        externalProductId,
        connectedVariants: connectResult.connectedVariants,
        unmatchedVariants: connectResult.unmatchedVariants,
      })
    } catch (err) {
      result.failed.push({
        productId,
        productName: product.name,
        reason: getErrorMessage(err),
      })
    }
  }

  if (result.fixed.length > 0) {
    await pushInventoryForProducts([productId])
    await pushPriceForProducts(marketplace, [productId])
  }

  await logSync(marketplace, 'revalidate_mapping', 'success', {
    productId,
    checked: result.checked,
    fixed: result.fixed.length,
    failed: result.failed.length,
  })

  return result
}

export interface AutoConnectByTitleResult {
  connected: {
    productId: string
    productName: string
    externalProductId: string
    connectedVariants: number
  }[]
  skipped: { productId: string; productName: string; reason: string }[]
}

/**
 * Auto-connects every currently-unlinked local product to a same-titled
 * listing on the platform, so staff only need to review the leftovers
 * instead of pasting in every external product id by hand. Delegates the
 * actual linking to connectExistingProductToMarketplace above so the
 * exact-match/variant rules stay in exactly one place — this only decides
 * which pairs are worth attempting (case-insensitively, since that's more
 * forgiving for a first pass; connectExistingProductToMarketplace still
 * enforces an exact, case-sensitive match and reports back if that fails).
 */
export async function autoConnectProductsByTitle(
  marketplace: MarketplaceName,
): Promise<AutoConnectByTitleResult> {
  const admin = getSupabaseAdminClient()
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  const adapter = getAdapter(marketplace)
  const fresh = await ensureFreshConnection(connection)

  let remoteProducts: Awaited<ReturnType<typeof adapter.listProducts>>
  try {
    remoteProducts = await adapter.listProducts(fresh)
  } catch (err) {
    await logSync(
      marketplace,
      'auto_connect_products',
      'failed',
      { stage: 'listProducts' },
      getErrorMessage(err),
    )
    throw err
  }

  try {
    const remoteByTitle = new Map<string, typeof remoteProducts>()
    for (const p of remoteProducts) {
      const key = p.name.trim().toLowerCase()
      const bucket = remoteByTitle.get(key) ?? []
      bucket.push(p)
      remoteByTitle.set(key, bucket)
    }

    const products = await getUnlinkedProducts(admin, connection.id)
    const result: AutoConnectByTitleResult = { connected: [], skipped: [] }

    // Fanned out concurrently, not one product at a time — each connect
    // attempt makes its own external TikTok API call, and going sequentially
    // on a catalog with many unmatched products risked the same serverless
    // timeout autoConnectProductsBySku's concurrency fix (below) already
    // addresses for that mode.
    const outcomes = await mapWithConcurrency(
      products,
      DETAIL_FETCH_CONCURRENCY,
      async (product) => {
        const matches =
          remoteByTitle.get(product.name.trim().toLowerCase()) ?? []
        if (matches.length === 0) {
          return {
            skipped: {
              productId: product.id,
              productName: product.name,
              reason: 'No TikTok product with a matching title.',
            },
          }
        }
        if (matches.length > 1) {
          return {
            skipped: {
              productId: product.id,
              productName: product.name,
              reason: `${matches.length} TikTok products share this title — connect manually.`,
            },
          }
        }

        try {
          const connectResult = await connectExistingProductToMarketplace(
            marketplace,
            product.id,
            matches[0].externalProductId,
          )
          return {
            connected: {
              productId: product.id,
              productName: product.name,
              externalProductId: matches[0].externalProductId,
              connectedVariants: connectResult.connectedVariants,
            },
          }
        } catch (err) {
          return {
            skipped: {
              productId: product.id,
              productName: product.name,
              reason: getErrorMessage(err),
            },
          }
        }
      },
    )

    for (const outcome of outcomes) {
      if (outcome.connected) result.connected.push(outcome.connected)
      else result.skipped.push(outcome.skipped)
    }

    await logSync(marketplace, 'auto_connect_products', 'success', {
      remoteProductsFound: remoteProducts.length,
      candidates: products.length,
      connected: result.connected.length,
      skipped: result.skipped.length,
    })

    return result
  } catch (err) {
    await logSync(
      marketplace,
      'auto_connect_products',
      'failed',
      { stage: 'matching' },
      getErrorMessage(err),
    )
    throw err
  }
}

export interface AutoConnectBySkuResult {
  connected: {
    productId: string
    productName: string
    externalProductId: string
    connectedVariants: number
  }[]
  skipped: { productId: string; productName: string; reason: string }[]
}

const DETAIL_FETCH_CONCURRENCY = 5

/**
 * Runs `fn` over `items` with at most `concurrency` in flight at once.
 * Fetching one remote product's detail at a time (see autoConnectProductsBySku
 * below) was slow enough on a real catalog to run past the serverless
 * function's time limit — the whole run got killed mid-request even though
 * most products had already connected successfully (visible as several
 * logged successes but the client only ever seeing a generic network
 * failure). Fanning the same calls out concurrently cuts wall-clock time by
 * roughly `concurrency`x.
 */
async function mapWithConcurrency<T, TResult>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<TResult>,
): Promise<TResult[]> {
  const results: TResult[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i])
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  )
  return results
}

/**
 * Same idea as autoConnectProductsByTitle, but trusts variant SKUs instead
 * of the product title — for products whose local and TikTok titles were
 * never kept in sync but whose SKUs are still the same source of truth.
 * Only connects when a local product's full set of active-variant SKUs is
 * an exact match (same count, same values) for one TikTok listing's SKUs —
 * a partial overlap is too easy to mistake for a genuinely different
 * product, so that's left for manual review instead of a best-effort link.
 *
 * listProducts only returns id/title, so this fetches full SKU detail for
 * every remote product via getProductByExternalId (the one endpoint
 * already confirmed to return real variant data) — one extra call per
 * TikTok product, done once per click rather than per local product.
 */
export async function autoConnectProductsBySku(
  marketplace: MarketplaceName,
): Promise<AutoConnectBySkuResult> {
  const admin = getSupabaseAdminClient()
  const connection = await getActiveConnection(marketplace)
  if (!connection) throw new MarketplaceNotConnectedError(marketplace)

  const adapter = getAdapter(marketplace)
  const fresh = await ensureFreshConnection(connection)

  let remoteProducts: Awaited<ReturnType<typeof adapter.listProducts>>
  try {
    remoteProducts = await adapter.listProducts(fresh)
  } catch (err) {
    await logSync(
      marketplace,
      'auto_connect_by_sku',
      'failed',
      { stage: 'listProducts' },
      getErrorMessage(err),
    )
    throw err
  }

  try {
    type RemoteDetail = {
      externalProductId: string
      skuSet: Set<string>
      variants: { externalVariantId: string; externalSku: string | null }[]
    }
    const detailResults = await mapWithConcurrency(
      remoteProducts,
      DETAIL_FETCH_CONCURRENCY,
      async (p): Promise<RemoteDetail | null> => {
        try {
          const detail = await adapter.getProductByExternalId(
            fresh,
            p.externalProductId,
          )
          const skus = detail.variants
            .map((v) => v.externalSku?.trim())
            .filter((s): s is string => Boolean(s))
          if (skus.length === 0) return null
          return {
            externalProductId: p.externalProductId,
            skuSet: new Set(skus),
            variants: detail.variants,
          }
        } catch {
          // Can't compare SKUs for a product TikTok won't return detail for —
          // it just won't be found as a match for anything below.
          return null
        }
      },
    )
    const remoteDetails = detailResults.filter(
      (d): d is RemoteDetail => d !== null,
    )

    const products = await getUnlinkedProducts(admin, connection.id)
    const result: AutoConnectBySkuResult = { connected: [], skipped: [] }

    for (const product of products) {
      const localSkus = product.variants
        .map((v) => v.sku?.trim())
        .filter((s): s is string => Boolean(s))
      if (localSkus.length === 0) {
        result.skipped.push({
          productId: product.id,
          productName: product.name,
          reason: 'This product has no SKUs to match.',
        })
        continue
      }
      const localSkuSet = new Set(localSkus)

      const matches = remoteDetails.filter(
        (r) =>
          r.skuSet.size === localSkuSet.size &&
          localSkus.every((sku) => r.skuSet.has(sku)),
      )

      if (matches.length === 0) {
        result.skipped.push({
          productId: product.id,
          productName: product.name,
          reason: 'No TikTok product with the exact same set of variant SKUs.',
        })
        continue
      }
      if (matches.length > 1) {
        result.skipped.push({
          productId: product.id,
          productName: product.name,
          reason: `${matches.length} TikTok products share this exact SKU set — connect manually.`,
        })
        continue
      }

      const match = matches[0]
      const skuToVariant = new Map(
        match.variants
          .filter(
            (v): v is { externalVariantId: string; externalSku: string } =>
              Boolean(v.externalSku),
          )
          .map((v) => [v.externalSku.trim(), v]),
      )

      const matchedVariants: {
        variantId: string
        externalVariantId: string
        externalSku: string | null
        externalProductId: string
      }[] = []
      let unresolved = false
      for (const v of product.variants) {
        const remoteVariant = v.sku ? skuToVariant.get(v.sku.trim()) : undefined
        if (!remoteVariant) {
          unresolved = true
          break
        }
        matchedVariants.push({
          variantId: v.id,
          externalVariantId: remoteVariant.externalVariantId,
          externalSku: remoteVariant.externalSku,
          externalProductId: match.externalProductId,
        })
      }
      if (unresolved) {
        result.skipped.push({
          productId: product.id,
          productName: product.name,
          reason: 'Could not map every variant to a distinct TikTok SKU.',
        })
        continue
      }

      try {
        await upsertVariantMappings(admin, connection.id, matchedVariants)
        await logSync(marketplace, 'auto_connect_by_sku', 'success', {
          productId: product.id,
          externalProductId: match.externalProductId,
          connectedVariants: matchedVariants.length,
        })
        result.connected.push({
          productId: product.id,
          productName: product.name,
          externalProductId: match.externalProductId,
          connectedVariants: matchedVariants.length,
        })
      } catch (err) {
        await logSync(
          marketplace,
          'auto_connect_by_sku',
          'failed',
          { productId: product.id, externalProductId: match.externalProductId },
          getErrorMessage(err),
        )
        result.skipped.push({
          productId: product.id,
          productName: product.name,
          reason: getErrorMessage(err),
        })
      }
    }

    await logSync(marketplace, 'auto_connect_by_sku', 'success', {
      remoteProductsFound: remoteProducts.length,
      candidates: products.length,
      connected: result.connected.length,
      skipped: result.skipped.length,
    })

    return result
  } catch (err) {
    await logSync(
      marketplace,
      'auto_connect_by_sku',
      'failed',
      { stage: 'matching' },
      getErrorMessage(err),
    )
    throw err
  }
}
