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
  parcelKey,
} from '#/lib/admin/returned-items'
import type {
  BuyerReturnRowInput,
  OrderLineInput,
  ReturnedParcel,
  ReturnedParcelCheck,
  ReturnedParcelKind,
} from '#/lib/admin/returned-items'
import {
  getReturnedItemsSchema,
  setReturnedParcelCheckSchema,
} from '#/lib/validation/admin/returned-items'
import type {
  OrderCancellationReason,
  OrderSource,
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

    const [returnRows, rtsCandidates] = await Promise.all([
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
            `cancellation_reason.eq.failed_delivery,cancellation_detail.eq."${TIKTOK_FAILED_DELIVERY_DETAIL}"`,
          )
          .order('cancelled_at', { ascending: true })
          .range(offset, offset + 999),
      ),
    ])
    const rtsOrders = rtsCandidates.filter(isRtsOrder)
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
      new Set([...returnsByOrder.keys(), ...rtsOrders.map((o) => o.id)]),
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
    let checksAvailable = true

    // Chunked .in() lookups — see lib/utils/paginate on why ids are never
    // passed in one large list.
    await Promise.all(
      chunkArray(orderIds, 200).map(async (chunk) => {
        const missingOrderIds = chunk.filter((id) => !orders.has(id))
        const [ordersRes, linesRes, shipmentsRes, missingRes, checksRes] =
          await Promise.all([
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

    const names = await staffNames(
      admin,
      checks.map((c) => c.checked_by),
    )
    const checkByKey = new Map(
      checks.map((c) => [parcelKey(c.kind, c.order_id), toCheck(c, names)]),
    )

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
      }
    }

    const parcels: ReturnedParcel[] = []
    for (const [orderId, rows] of returnsByOrder) {
      const order = orders.get(orderId)
      if (!order) continue
      const parts = buildBuyerReturnParts(rows, linesById, missingByLine)
      parcels.push({
        ...base(order, 'buyer_return'),
        ...parts,
        dateKey: storeLocalDateKey(parts.returnedAt),
      })
    }
    for (const order of rtsOrders) {
      if (!order.cancelled_at) continue
      parcels.push({
        ...base(order, 'rts'),
        ...buildRtsParts(linesByOrder.get(order.id) ?? [], missingByLine),
        reason:
          order.cancellation_reason === 'failed_delivery'
            ? 'Failed delivery'
            : (order.cancellation_detail ?? 'Failed delivery'),
        returnedAt: order.cancelled_at,
        dateKey: storeLocalDateKey(order.cancelled_at),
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
