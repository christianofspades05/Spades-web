import type { getSupabaseAdminClient } from '#/lib/supabase/admin'
import type { requireStaff } from '#/lib/auth/guards'
import { pushInventoryForVariant } from '#/server/integrations/marketplaces/sync-engine'
import {
  invalidateProductDetailCache,
  invalidateStorefrontListingCache,
} from '#/server/products/queries'
import type { Inventory } from '#/types/entities'
import { logStaffActivity } from './activity-log'

// Server-only. Import it dynamically from inside server-function handlers
// (never at module top level of a createServerFn file), or it gets bundled
// into the browser.

/**
 * The audited on-hand change behind every staff stock edit: updates
 * `inventory` (main location), writes an `inventory_movements` row, logs
 * staff activity, refreshes storefront caches and pushes the new quantity
 * to marketplaces. Shared by adjustInventory and cancelOrder's
 * out-of-stock quick edit so both stay identical.
 */
export async function applyInventoryDelta(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  staff: Awaited<ReturnType<typeof requireStaff>>,
  variantId: string,
  requestedDelta: number,
  note: string | null,
  /** When given, on-hand ends at exactly this, whatever it is right now. */
  targetOnHand?: number,
): Promise<Inventory> {
  const { data: current, error: readError } = await admin
    .from('inventory')
    .select('*')
    .eq('variant_id', variantId)
    .eq('location_code', 'main')
    .single()
  if (readError) throw readError

  const quantityDelta =
    targetOnHand === undefined
      ? requestedDelta
      : targetOnHand - current.quantity_on_hand
  // Already at the target (e.g. the same edit saved twice): nothing to do.
  if (quantityDelta === 0) return current

  const { data: updated, error: updateError } = await admin
    .from('inventory')
    .update({
      quantity_on_hand: current.quantity_on_hand + quantityDelta,
    })
    .eq('id', current.id)
    .select('*')
    .single()
  if (updateError) {
    // inventory_reserved_le_on_hand (0001_init_schema.sql:213) blocks
    // dropping on-hand below what's already reserved by an active
    // cart/checkout for this variant. The admin UI only ever asks staff
    // to edit *available* stock now (QuantityEditor computes this same
    // delta from a desired available quantity), which keeps this
    // constraint satisfied by construction as long as the target is >= 0
    // — so hitting it here means reserved grew between page load and
    // save (someone else just added/checked out with this variant).
    if (
      updateError.code === '23514' &&
      updateError.message.includes('inventory_reserved_le_on_hand')
    ) {
      throw new Error(
        "Can't save — the number reserved in active carts/checkouts for this variant changed since the page loaded. Refresh and try again.",
      )
    }
    throw updateError
  }

  const { error: movementError } = await admin
    .from('inventory_movements')
    .insert({
      variant_id: variantId,
      location_code: 'main',
      movement_type: quantityDelta > 0 ? 'purchase_in' : 'adjustment',
      quantity_delta: quantityDelta,
      note,
      created_by: staff.auth_user_id,
    })
  if (movementError) throw movementError

  await invalidateStorefrontListingCache()
  await invalidateProductDetailCache()
  await logStaffActivity(staff, 'inventory.adjust', 'inventory', updated.id, {
    variantId,
    delta: quantityDelta,
    // The on-hand quantity right after this specific edit — not derivable
    // from today's current stock minus delta later, since a sale/return
    // can move stock again afterward without ever going through a staff
    // activity log of its own (see LastUpdatedBadge's stock-change tooltip).
    newQuantity: updated.quantity_on_hand,
  })

  // Awaited (not fire-and-forget) — on serverless, work kicked off after
  // the response is sent isn't guaranteed to finish. A marketplace being
  // down/rate-limited still shouldn't fail the actual stock adjustment
  // though — pushInventoryForVariant already logs its own success/failure
  // to sync_logs and retries with backoff, so swallow the error here.
  await pushInventoryForVariant(variantId).catch(() => {})

  return updated
}
