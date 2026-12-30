import { createServerFn } from '@tanstack/react-start'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { chunkArray, fetchAllRows } from '#/lib/utils/paginate'
import {
  storeLocalDateKey,
  storeRangeToUtcBounds,
} from '#/lib/utils/date-range'
import { normalizeCarrier } from '#/lib/admin/missing-items'
import {
  TIKTOK_FAILED_DELIVERY_DETAIL,
  buildBuyerReturnParts,
  buildRtsParts,
  isRtsOrder,
  isShopeeShippedCancel,
  parcelKey,
  parcelOutcomeFromItems,
} from '#/lib/admin/returned-items'
import type {
  BuyerReturnRowInput,
  OrderLineInput,
  ReturnedItemCheck,
  ReturnedParcel,
  ReturnedParcelCheck,
  ReturnedParcelKind,
  ReturnedParcelVideo,
} from '#/lib/admin/returned-items'
import {
  getReturnedItemsSchema,
  scanReturnedParcelSchema,
  setReturnedItemCheckSchema,
  setReturnedParcelCheckSchema,
} from '#/lib/validation/admin/returned-items'
import type {
  OrderCancellationReason,
  OrderSource,
  ReturnedItemCheckRow,
  ReturnedParcelCheckRow,
} from '#/types/entities'
import { logStaffActivity } from './activity-log'
import { applyMissingItemCounts } from './missing-items'

/**
 * Returned Items checklist — see migration 0159 and lib/admin/returned-items.
 * The list is computed from the same data as the Incoming Returns tab
 * (returns rows) and the Return Intelligence RTS rule (failed-delivery
 * cancellations); only staff ticks/notes are stored.
 */

// Same set that runs the failed-delivery / missing-items checks.
const MANAGE_ROLES = ['super_admin', 'admin', 'manager', 'packer'] as const

type Admin = ReturnType<typeof getSupabaseAdminClient>

export interface ReturnedItemsResult {
  from: string
  to: string
  parcels: ReturnedParcel[]
  /** False until migration 0159 is applied: the list still shows, ticks
   *  can't be saved. */
  checksAvailable: boolean
}

interface OrderRow {
  id: string
  order_number: string
  source: OrderSource
  status: string
  cancellation_reason: OrderCancellationReason | null
  cancellation_detail: string | null
  cancelled_at: string | null
  shipping_method: string
  customer: { full_name: string | null; email: string } | null
}

const ORDER_COLUMNS =
  'id, order_number, source, status, cancellation_reason, cancellation_detail, cancelled_at, shipping_method, customer:customers(full_name, email)'

/**
 * Which of these cancelled orders had shipped before they were cancelled
 * (chunked — see lib/utils/paginate on large .in() lists).
 */
export async function shippedBeforeCancelIds(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  candidates: Pick<OrderRow, 'id' | 'cancelled_at'>[],
): Promise<Set<string>> {
  const shipped = new Set<string>()
  const cancelledAt = new Map(candidates.map((o) => [o.id, o.cancelled_at]))
  for (const chunk of chunkArray(Array.from(cancelledAt.keys()), 200)) {
    const { data, error } = await admin
      .from('shipments')
      .select('order_id, shipped_at')
      .in('order_id', chunk)
      .not('shipped_at', 'is', null)
    if (error) throw error
    for (const sh of data) {
      const at = cancelledAt.get(sh.order_id)
      if (sh.shipped_at && (!at || sh.shipped_at < at)) shipped.add(sh.order_id)
    }
  }
  return shipped
}

function isMissingTableError(error: { code?: string; message?: string }) {
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    /returned_parcel_checks/.test(error.message ?? '')
  )
}

async function staffNames(
  admin: Admin,
  ids: (string | null)[],
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids.filter((v): v is string => !!v)))
  if (unique.length === 0) return new Map()
  const { data, error } = await admin
    .from('staff_users')
    .select('id, full_name')
    .in('id', unique)
  if (error) throw error
  return new Map(data.map((s) => [s.id, s.full_name]))
}

function toItemCheck(
  row: ReturnedItemCheckRow,
  names: Map<string, string>,
): ReturnedItemCheck {
  return {
    outcome: row.outcome,
    quantityReceived: row.quantity_received,
    restockedQuantity: row.restocked_quantity,
    note: row.note,
    checkedAt: row.checked_at,
    checkedByName: row.checked_by ? (names.get(row.checked_by) ?? null) : null,
  }
}

function toCheck(
  row: ReturnedParcelCheckRow,
  names: Map<string, string>,
): ReturnedParcelCheck {
  return {
    outcome: row.outcome,
    note: row.note,
    checkedAt: row.checked_at,
    checkedByName: row.checked_by ? (names.get(row.checked_by) ?? null) : null,
  }
}

export const getReturnedItems = createServerFn({ method: 'GET' })
  .validator(getReturnedItemsSchema)
  .handler(async ({ data }): Promise<ReturnedItemsResult> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const { start, end } = storeRangeToUtcBounds(data.from, data.to)

    const [returnRows, rtsCandidates, scansInRange] = await Promise.all([
      fetchAllRows((offset) =>
        admin
          .from('returns')
          .select(
            'id, order_id, order_item_id, reason, quantity, refund_amount_cents, resolved_at, return_tracking_number, return_carrier',
          )
          .in('status', ['refunded', 'received'])
          .gte('resolved_at', start)
          .lte('resolved_at', end)
          .order('resolved_at', { ascending: true })
          .range(offset, offset + 999),
      ),
      fetchAllRows<OrderRow>((offset) =>
        admin
          .from('orders')
          .select(ORDER_COLUMNS)
          .eq('status', 'cancelled')
          .gte('cancelled_at', start)
          .lte('cancelled_at', end)
          .or(
            `cancellation_reason.eq.failed_delivery,cancellation_detail.eq."${TIKTOK_FAILED_DELIVERY_DETAIL}",and(source.eq.shopee,cancellation_reason.eq.platform_cancelled)`,
          )
          .order('cancelled_at', { ascending: true })
          .range(offset, offset + 999),
      ),
      fetchAllRows((offset) =>
        admin
          .from('returned_parcel_scans')
          .select('order_id, tracking_number, scanned_at')
          .gte('scanned_at', start)
          .lte('scanned_at', end)
          .order('scanned_at', { ascending: true })
          .range(offset, offset + 999),
      ),
    ])
    const shopeeShipped = await shippedBeforeCancelIds(
      admin,
      rtsCandidates.filter((o) => isShopeeShippedCancel(o, true)),
    )
    const rtsOrders = rtsCandidates.filter((o) =>
      isRtsOrder(o, shopeeShipped.has(o.id)),
    )
    const buyerReturns: BuyerReturnRowInput[] = returnRows.flatMap((r) =>
      r.resolved_at ? [{ ...r, resolved_at: r.resolved_at }] : [],
    )

    const returnsByOrder = new Map<string, BuyerReturnRowInput[]>()
    for (const r of buyerReturns) {
      const list = returnsByOrder.get(r.order_id) ?? []
      list.push(r)
      returnsByOrder.set(r.order_id, list)
    }

    const orderIds = Array.from(
      new Set([
        ...returnsByOrder.keys(),
        ...rtsOrders.map((o) => o.id),
        ...scansInRange.map((s) => s.order_id),
      ]),
    )
    if (orderIds.length === 0) {
      return {
        from: data.from,
        to: data.to,
        parcels: [],
        checksAvailable: true,
      }
    }

    const orders = new Map<string, OrderRow>(rtsOrders.map((o) => [o.id, o]))
    const linesByOrder = new Map<string, OrderLineInput[]>()
    const linesById = new Map<string, OrderLineInput>()
    const shipmentByOrder = new Map<
      string,
      { carrier: string | null; tracking_number: string | null }
    >()
    const missingByLine = new Map<string, number>()
    const checks: ReturnedParcelCheckRow[] = []
    const itemChecks: ReturnedItemCheckRow[] = []
    // Every scanned order among these (any day): a scanned order is listed
    // on its scan day only, not again when it's later cancelled.
    const scannedOrderIds = new Set<string>()
    const videoRows: {
      id: string
      order_id: string
      kind: ReturnedParcelKind
      duration_seconds: number
      created_at: string
      recorded_by: string | null
      deleted_at: string | null
    }[] = []
    let checksAvailable = true

    // Chunked .in() lookups — see lib/utils/paginate on why ids are never
    // passed in one large list.
    await Promise.all(
      chunkArray(orderIds, 200).map(async (chunk) => {
        const missingOrderIds = chunk.filter((id) => !orders.has(id))
        const [
          ordersRes,
          linesRes,
          shipmentsRes,
          missingRes,
          checksRes,
          itemChecksRes,
          scansRes,
          videosRes,
        ] = await Promise.all([
          missingOrderIds.length > 0
            ? admin
                .from('orders')
                .select(ORDER_COLUMNS)
                .in('id', missingOrderIds)
            : Promise.resolve({ data: [] as OrderRow[], error: null }),
          admin
            .from('order_items')
            .select(
              'id, order_id, product_name_snapshot, variant_label_snapshot, quantity, line_total_cents',
            )
            .in('order_id', chunk)
            .order('created_at', { ascending: true }),
          admin
            .from('shipments')
            .select('order_id, carrier, tracking_number, created_at')
            .in('order_id', chunk)
            .order('created_at', { ascending: true }),
          admin
            .from('order_missing_items')
            .select('order_item_id, quantity_missing')
            .in('order_id', chunk),
          admin
            .from('returned_parcel_checks')
            .select('*')
            .in('order_id', chunk),
          admin.from('returned_item_checks').select('*').in('order_id', chunk),
          admin
            .from('returned_parcel_scans')
            .select('order_id')
            .in('order_id', chunk),
          admin
            .from('returned_parcel_videos')
            .select(
              'id, order_id, kind, duration_seconds, created_at, recorded_by, deleted_at',
            )
            .in('order_id', chunk)
            .order('created_at', { ascending: false }),
        ])
        if (ordersRes.error) throw ordersRes.error
        if (linesRes.error) throw linesRes.error
        if (shipmentsRes.error) throw shipmentsRes.error
        if (missingRes.error) throw missingRes.error
        if (checksRes.error) {
          if (!isMissingTableError(checksRes.error)) throw checksRes.error
          checksAvailable = false
        } else {
          checks.push(...checksRes.data)
        }
        if (itemChecksRes.error) {
          if (!isMissingTableError(itemChecksRes.error)) {
            throw itemChecksRes.error
          }
          checksAvailable = false
        } else {
          itemChecks.push(...itemChecksRes.data)
        }
        if (scansRes.error) {
          if (!isMissingTableError(scansRes.error)) throw scansRes.error
        } else {
          for (const sc of scansRes.data) scannedOrderIds.add(sc.order_id)
        }
        // Before migration 0165 there are simply no videos.
        if (videosRes.error) {
          if (!isMissingTableError(videosRes.error)) throw videosRes.error
        } else {
          videoRows.push(...videosRes.data)
        }

        for (const o of ordersRes.data as OrderRow[]) orders.set(o.id, o)
        for (const l of linesRes.data) {
          const list = linesByOrder.get(l.order_id) ?? []
          list.push(l)
          linesByOrder.set(l.order_id, list)
          linesById.set(l.id, l)
        }
        // Latest shipment with a tracking number / carrier wins.
        for (const s of shipmentsRes.data) {
          const prev = shipmentByOrder.get(s.order_id)
          shipmentByOrder.set(s.order_id, {
            carrier: s.carrier ?? prev?.carrier ?? null,
            tracking_number: s.tracking_number ?? prev?.tracking_number ?? null,
          })
        }
        for (const m of missingRes.data) {
          missingByLine.set(m.order_item_id, m.quantity_missing)
        }
      }),
    )

    const names = await staffNames(admin, [
      ...checks.map((c) => c.checked_by),
      ...itemChecks.map((c) => c.checked_by),
      ...videoRows.map((v) => v.recorded_by),
    ])
    const videosByKey = new Map<string, ReturnedParcelVideo[]>()
    for (const v of videoRows) {
      const key = parcelKey(v.kind, v.order_id)
      const list = videosByKey.get(key) ?? []
      list.push({
        id: v.id,
        durationSeconds: v.duration_seconds,
        createdAt: v.created_at,
        recordedByName: v.recorded_by
          ? (names.get(v.recorded_by) ?? null)
          : null,
        deleted: v.deleted_at !== null,
      })
      videosByKey.set(key, list)
    }
    const checkByKey = new Map(
      checks.map((c) => [parcelKey(c.kind, c.order_id), toCheck(c, names)]),
    )
    const itemChecksByKey = new Map<string, Map<string, ReturnedItemCheck>>()
    for (const c of itemChecks) {
      const key = parcelKey(c.kind, c.order_id)
      const byLine = itemChecksByKey.get(key) ?? new Map()
      byLine.set(c.order_item_id, toItemCheck(c, names))
      itemChecksByKey.set(key, byLine)
    }

    function base(order: OrderRow, kind: ReturnedParcelKind) {
      const shipment = shipmentByOrder.get(order.id)
      const key = parcelKey(kind, order.id)
      return {
        key,
        orderId: order.id,
        orderNumber: order.order_number,
        kind,
        source: order.source,
        // Same customer field as the Incoming Returns tab (marketplaces
        // already mask buyer names).
        customerName:
          order.customer?.full_name ?? order.customer?.email ?? 'Unknown',
        trackingNumber: shipment?.tracking_number ?? null,
        carrier: shipment
          ? normalizeCarrier(shipment.carrier, order.shipping_method)
          : null,
        check: checkByKey.get(key) ?? null,
        scanned: false,
        videos: videosByKey.get(key) ?? [],
      }
    }

    const parcels: ReturnedParcel[] = []
    // A scanned order is listed on its scan day only (see below), not
    // again on the day the platform completes its return.
    for (const [orderId, rows] of returnsByOrder) {
      const order = orders.get(orderId)
      if (!order || scannedOrderIds.has(orderId)) continue
      const parts = buildBuyerReturnParts(
        rows,
        linesById,
        missingByLine,
        itemChecksByKey.get(parcelKey('buyer_return', orderId)),
      )
      parcels.push({
        ...base(order, 'buyer_return'),
        ...parts,
        dateKey: storeLocalDateKey(parts.returnedAt),
      })
    }
    for (const order of rtsOrders) {
      if (!order.cancelled_at || scannedOrderIds.has(order.id)) continue
      parcels.push({
        ...base(order, 'rts'),
        ...buildRtsParts(
          linesByOrder.get(order.id) ?? [],
          missingByLine,
          itemChecksByKey.get(parcelKey('rts', order.id)),
        ),
        reason:
          order.cancellation_reason === 'failed_delivery'
            ? 'Failed delivery'
            : (order.cancellation_detail ?? 'Failed delivery'),
        returnedAt: order.cancelled_at,
        dateKey: storeLocalDateKey(order.cancelled_at),
      })
    }
    // Scanned marketplace buyer returns: every return row the platform
    // hasn't rejected, whether or not it has completed the return yet
    // (TikTok only completes one after the seller accepts the parcel).
    const scanReturnsByOrder = new Map<string, BuyerReturnRowInput[]>()
    for (const chunk of chunkArray(
      scansInRange.map((sc) => sc.order_id),
      200,
    )) {
      const { data: rows, error } = await admin
        .from('returns')
        .select(
          'id, order_id, order_item_id, reason, quantity, refund_amount_cents, resolved_at, return_tracking_number, return_carrier',
        )
        .in('order_id', chunk)
        .neq('status', 'rejected')
      if (error) throw error
      for (const r of rows) {
        const list = scanReturnsByOrder.get(r.order_id) ?? []
        list.push({ ...r, resolved_at: r.resolved_at ?? '' })
        scanReturnsByOrder.set(r.order_id, list)
      }
    }

    for (const scan of scansInRange) {
      const order = orders.get(scan.order_id)
      if (!order) continue
      const scanReturns = scanReturnsByOrder.get(order.id)
      if (scanReturns && scanReturns.length > 0) {
        const parts = buildBuyerReturnParts(
          scanReturns.map((r) => ({ ...r, resolved_at: scan.scanned_at })),
          linesById,
          missingByLine,
          itemChecksByKey.get(parcelKey('buyer_return', order.id)),
        )
        parcels.push({
          ...base(order, 'buyer_return'),
          ...parts,
          scanned: true,
          returnedAt: scan.scanned_at,
          dateKey: storeLocalDateKey(scan.scanned_at),
        })
        continue
      }
      parcels.push({
        ...base(order, 'rts'),
        ...buildRtsParts(
          linesByOrder.get(order.id) ?? [],
          missingByLine,
          itemChecksByKey.get(parcelKey('rts', order.id)),
        ),
        scanned: true,
        reason: isRtsOrder(order, true)
          ? 'Failed delivery'
          : order.status === 'cancelled'
            ? 'Scanned in · order cancelled'
            : `Scanned in · order ${order.status.replace(/_/g, ' ')}`,
        returnedAt: scan.scanned_at,
        dateKey: storeLocalDateKey(scan.scanned_at),
      })
    }
    parcels.sort((a, b) => a.returnedAt.localeCompare(b.returnedAt))

    return { from: data.from, to: data.to, parcels, checksAvailable }
  })

export const setReturnedParcelCheck = createServerFn({ method: 'POST' })
  .validator(setReturnedParcelCheckSchema)
  .handler(async ({ data }): Promise<ReturnedParcelCheck> => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()

    const { data: order, error: orderError } = await admin
      .from('orders')
      .select('id, order_number')
      .eq('id', data.orderId)
      .maybeSingle()
    if (orderError) throw orderError
    if (!order) throw new Error('Order not found')

    // "Missing items": record the units per line on the shared Missing
    // Items data (0158), checked against what was ordered.
    let missingLines: Parameters<typeof applyMissingItemCounts>[2] | undefined
    if (data.missingItems) {
      const { data: lines, error } = await admin
        .from('order_items')
        .select('id, variant_id, quantity, product_name_snapshot')
        .eq('order_id', data.orderId)
      if (error) throw error
      const byId = new Map(lines.map((l) => [l.id, l]))
      missingLines = data.missingItems.map((m) => {
        const line = byId.get(m.orderItemId)
        if (!line) throw new Error('That item is not on this order')
        if (m.quantityMissing > line.quantity) {
          throw new Error(
            `Only ${line.quantity} of ${line.product_name_snapshot} were ordered`,
          )
        }
        return {
          orderId: data.orderId,
          orderItemId: line.id,
          variantId: line.variant_id,
          quantityMissing: m.quantityMissing,
        }
      })
    }

    const { data: existing, error: existingError } = await admin
      .from('returned_parcel_checks')
      .select('*')
      .eq('order_id', data.orderId)
      .eq('kind', data.kind)
      .maybeSingle()
    if (existingError) throw existingError

    const now = new Date().toISOString()
    const changes: Partial<ReturnedParcelCheckRow> = {
      updated_by: staff.id,
      updated_at: now,
    }
    if (data.outcome !== undefined) {
      changes.outcome = data.outcome
      // Who ticked it and when; a re-tick with the same outcome keeps the
      // original stamp.
      if (data.outcome === null) {
        changes.checked_at = null
        changes.checked_by = null
      } else if (existing?.outcome !== data.outcome) {
        changes.checked_at = now
        changes.checked_by = staff.id
      }
    }
    if (data.note !== undefined) changes.note = data.note

    if (missingLines) await applyMissingItemCounts(admin, staff, missingLines)

    let saved: ReturnedParcelCheckRow
    if (existing) {
      const { data: row, error } = await admin
        .from('returned_parcel_checks')
        .update(changes)
        .eq('id', existing.id)
        .select('*')
        .single()
      if (error) throw error
      saved = row
    } else {
      const { data: row, error } = await admin
        .from('returned_parcel_checks')
        .insert({ order_id: data.orderId, kind: data.kind, ...changes })
        .select('*')
        .single()
      if (error) throw error
      saved = row
    }

    await logStaffActivity(staff, 'returned_parcel.check', 'order', order.id, {
      order_number: order.order_number,
      kind: data.kind,
      ...(data.outcome !== undefined
        ? { outcome: data.outcome, previous_outcome: existing?.outcome ?? null }
        : {}),
      ...(data.note !== undefined ? { note: data.note } : {}),
      ...(data.missingItems ? { missing_items: data.missingItems } : {}),
    })

    const names = await staffNames(admin, [saved.checked_by])
    return toCheck(saved, names)
  })

/** The order lines that make up a parcel: every line for a failed
 *  delivery or scanned order, only the returned lines for a buyer return. */
async function parcelLineIds(
  admin: Admin,
  orderId: string,
  kind: ReturnedParcelKind,
): Promise<{ id: string; quantity: number }[]> {
  if (kind === 'rts') {
    const { data, error } = await admin
      .from('order_items')
      .select('id, quantity')
      .eq('order_id', orderId)
    if (error) throw error
    return data
  }
  const { data, error } = await admin
    .from('returns')
    .select('order_item_id, quantity')
    .eq('order_id', orderId)
    .neq('status', 'rejected')
  if (error) throw error
  const byLine = new Map<string, number>()
  for (const r of data) {
    if (!r.order_item_id) continue
    byLine.set(r.order_item_id, (byLine.get(r.order_item_id) ?? 0) + r.quantity)
  }
  return Array.from(byLine, ([id, quantity]) => ({ id, quantity }))
}

export interface SetReturnedItemCheckResult {
  item: ReturnedItemCheck | null
  parcelCheck: ReturnedParcelCheck | null
  /** Units put into (positive) or taken back out of (negative) stock. */
  stockChange: number
  missingQuantity: number
}

/**
 * One product's check. Received units go back into stock in the same
 * database transaction (set_returned_item_check, 0164), never twice; the
 * shortfall of a "missing" check goes on Missing Items. The parcel's own
 * outcome is then recomputed from all its products.
 */
export const setReturnedItemCheck = createServerFn({ method: 'POST' })
  .validator(setReturnedItemCheckSchema)
  .handler(async ({ data }): Promise<SetReturnedItemCheckResult> => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()

    const [orderRes, lineRes, existingRes, parcelLines] = await Promise.all([
      admin
        .from('orders')
        .select('id, order_number')
        .eq('id', data.orderId)
        .maybeSingle(),
      admin
        .from('order_items')
        .select(
          'id, variant_id, quantity, product_name_snapshot, variant_label_snapshot',
        )
        .eq('id', data.orderItemId)
        .eq('order_id', data.orderId)
        .maybeSingle(),
      admin
        .from('returned_item_checks')
        .select('*')
        .eq('order_id', data.orderId)
        .eq('kind', data.kind)
        .eq('order_item_id', data.orderItemId)
        .maybeSingle(),
      parcelLineIds(admin, data.orderId, data.kind),
    ])
    if (orderRes.error) throw orderRes.error
    if (lineRes.error) throw lineRes.error
    if (existingRes.error) throw existingRes.error
    const order = orderRes.data
    const line = lineRes.data
    if (!order) throw new Error('Order not found')
    if (!line) throw new Error('That item is not on this order')
    const inParcel = parcelLines.find((l) => l.id === line.id)
    if (!inParcel) throw new Error('That item is not in this return')
    const expected = Math.min(inParcel.quantity, line.quantity)

    const missing = data.outcome === 'missing' ? (data.quantityMissing ?? 0) : 0
    if (missing > expected) {
      throw new Error(
        `Only ${expected} of ${line.product_name_snapshot} should be in this parcel`,
      )
    }
    const received =
      data.outcome === 'received'
        ? expected
        : data.outcome === 'missing'
          ? expected - missing
          : 0

    const { data: stockChange, error: rpcError } = await admin.rpc(
      'set_returned_item_check',
      {
        p_order_id: data.orderId,
        p_kind: data.kind,
        p_order_item_id: data.orderItemId,
        p_outcome: data.outcome,
        p_quantity_received: received,
        p_note: data.note ?? null,
        p_staff_id: staff.id,
      },
    )
    if (rpcError) throw new Error(rpcError.message)

    // Missing Items: record the shortfall, and clear one this check
    // recorded before (never one entered elsewhere).
    if (data.outcome === 'missing' || existingRes.data?.outcome === 'missing') {
      await applyMissingItemCounts(admin, staff, [
        {
          orderId: data.orderId,
          orderItemId: line.id,
          variantId: line.variant_id,
          quantityMissing: missing,
          note: data.outcome === 'missing' ? (data.note ?? null) : null,
        },
      ])
    }

    // Keep the parcel's overall outcome in step (unless it's "no parcel").
    const { data: allChecks, error: allError } = await admin
      .from('returned_item_checks')
      .select('*')
      .eq('order_id', data.orderId)
      .eq('kind', data.kind)
    if (allError) throw allError
    const checkByLine = new Map(allChecks.map((c) => [c.order_item_id, c]))
    const outcome = parcelOutcomeFromItems(
      parcelLines.map((l) => ({
        orderItemId: l.id,
        check: checkByLine.get(l.id) ?? null,
      })),
    )
    const { data: parcelRow, error: parcelError } = await admin
      .from('returned_parcel_checks')
      .select('*')
      .eq('order_id', data.orderId)
      .eq('kind', data.kind)
      .maybeSingle()
    if (parcelError) throw parcelError
    let savedParcel: ReturnedParcelCheckRow | null = parcelRow
    if (parcelRow?.outcome !== 'no_parcel' && parcelRow?.outcome !== outcome) {
      const now = new Date().toISOString()
      const changes = {
        outcome,
        checked_at: outcome ? now : null,
        checked_by: outcome ? staff.id : null,
        updated_by: staff.id,
        updated_at: now,
      }
      const res = parcelRow
        ? await admin
            .from('returned_parcel_checks')
            .update(changes)
            .eq('id', parcelRow.id)
            .select('*')
            .single()
        : await admin
            .from('returned_parcel_checks')
            .insert({ order_id: data.orderId, kind: data.kind, ...changes })
            .select('*')
            .single()
      if (res.error) throw res.error
      savedParcel = res.data
    }

    await logStaffActivity(staff, 'returned_item.check', 'order', order.id, {
      order_number: order.order_number,
      kind: data.kind,
      order_item_id: line.id,
      product: line.variant_label_snapshot
        ? `${line.product_name_snapshot} (${line.variant_label_snapshot})`
        : line.product_name_snapshot,
      outcome: data.outcome,
      previous_outcome: existingRes.data?.outcome ?? null,
      quantity_received: received,
      quantity_missing: missing,
      stock_change: stockChange,
      ...(data.note ? { note: data.note } : {}),
    })

    const saved = checkByLine.get(line.id)
    const names = await staffNames(admin, [
      saved?.checked_by ?? null,
      savedParcel?.checked_by ?? null,
    ])
    return {
      item: saved ? toItemCheck(saved, names) : null,
      parcelCheck: savedParcel ? toCheck(savedParcel, names) : null,
      stockChange,
      missingQuantity: missing,
    }
  })

export type ScanReturnedParcelResult =
  | {
      status: 'found' | 'added'
      parcelKey: string
      orderNumber: string
      /** Store-local day the parcel is listed under. */
      dateKey: string
    }
  | { status: 'not_listed'; message: string }

function ilikeExact(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`)
}

/**
 * Staff scan a returned parcel's tracking number (the order's own, or a
 * marketplace return's waybill). A parcel already on the checklist is found
 * (any day). One that isn't is added to today's list: a website (storefront
 * / admin) order — without cancelling it — or a TikTok Shop / Shopee buyer
 * return the platform hasn't completed yet (TikTok completes one only after
 * the seller accepts the parcel, so it would otherwise never be listed).
 */
export const scanReturnedParcel = createServerFn({ method: 'POST' })
  .validator(scanReturnedParcelSchema)
  .handler(async ({ data }): Promise<ScanReturnedParcelResult> => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()
    const tracking = data.trackingNumber
    const pattern = ilikeExact(tracking)

    const [shipmentsRes, returnsRes] = await Promise.all([
      admin
        .from('shipments')
        .select('order_id, created_at')
        .ilike('tracking_number', pattern)
        .order('created_at', { ascending: false })
        .limit(5),
      admin
        .from('returns')
        .select('order_id')
        .ilike('return_tracking_number', pattern)
        .limit(1),
    ])
    if (shipmentsRes.error) throw shipmentsRes.error
    if (returnsRes.error) throw returnsRes.error

    // The buyer's own return waybill (TikTok Shop / Shopee) wins over the
    // order's outbound tracking.
    const orderId =
      returnsRes.data[0]?.order_id ?? shipmentsRes.data[0]?.order_id
    if (!orderId) {
      return {
        status: 'not_listed',
        message: `No order has tracking number ${tracking}.`,
      }
    }
    const [orderRes, scanRes, orderReturnsRes] = await Promise.all([
      admin.from('orders').select(ORDER_COLUMNS).eq('id', orderId).single(),
      admin
        .from('returned_parcel_scans')
        .select('scanned_at')
        .eq('order_id', orderId)
        .maybeSingle(),
      admin
        .from('returns')
        .select('status, resolved_at')
        .eq('order_id', orderId)
        .neq('status', 'rejected'),
    ])
    if (orderRes.error) throw orderRes.error
    if (scanRes.error) throw scanRes.error
    if (orderReturnsRes.error) throw orderReturnsRes.error
    const order = orderRes.data as OrderRow
    const orderReturns = orderReturnsRes.data
    const kind: ReturnedParcelKind =
      orderReturns.length > 0 ? 'buyer_return' : 'rts'

    if (scanRes.data) {
      return {
        status: 'found',
        parcelKey: parcelKey(kind, order.id),
        orderNumber: order.order_number,
        dateKey: storeLocalDateKey(scanRes.data.scanned_at),
      }
    }
    const shippedFirst =
      isShopeeShippedCancel(order, true) &&
      (await shippedBeforeCancelIds(admin, [order])).has(order.id)
    if (
      kind === 'rts' &&
      isRtsOrder(order, shippedFirst) &&
      order.cancelled_at
    ) {
      return {
        status: 'found',
        parcelKey: parcelKey('rts', order.id),
        orderNumber: order.order_number,
        dateKey: storeLocalDateKey(order.cancelled_at),
      }
    }
    const completedAt = orderReturns
      .filter(
        (r) =>
          (r.status === 'refunded' || r.status === 'received') && r.resolved_at,
      )
      .map((r) => r.resolved_at as string)
      .sort()[0]
    if (completedAt) {
      return {
        status: 'found',
        parcelKey: parcelKey('buyer_return', order.id),
        orderNumber: order.order_number,
        dateKey: storeLocalDateKey(completedAt),
      }
    }
    // Not listed yet: a website order, or a marketplace return the platform
    // hasn't completed (TikTok waits for the seller to accept the parcel)
    // — either way it's physically here now, so it goes on today's list.
    if (
      kind === 'rts' &&
      order.source !== 'storefront' &&
      order.source !== 'admin'
    ) {
      const channel = order.source === 'shopee' ? 'Shopee' : 'TikTok Shop'
      return {
        status: 'not_listed',
        message: `${order.order_number} is a ${channel} order with no return or failed delivery on ${channel} yet. It shows up here once ${channel} marks it.`,
      }
    }

    const { data: scan, error: scanError } = await admin
      .from('returned_parcel_scans')
      .upsert(
        { order_id: order.id, tracking_number: tracking, scanned_by: staff.id },
        { onConflict: 'order_id', ignoreDuplicates: true },
      )
      .select('scanned_at')
      .maybeSingle()
    if (scanError) throw scanError
    await logStaffActivity(staff, 'returned_parcel.scan', 'order', order.id, {
      order_number: order.order_number,
      tracking_number: tracking,
      kind,
    })
    return {
      status: 'added',
      parcelKey: parcelKey(kind, order.id),
      orderNumber: order.order_number,
      dateKey: storeLocalDateKey(scan?.scanned_at ?? new Date().toISOString()),
    }
  })
