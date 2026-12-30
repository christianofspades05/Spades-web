import { createServerFn } from '@tanstack/react-start'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { chunkArray, fetchAllRows } from '#/lib/utils/paginate'
import { storeRangeToUtcBounds } from '#/lib/utils/date-range'
import { normalizeCarrier } from '#/lib/admin/missing-items'
import {
  getMissingItemsAnalyticsSchema,
  recordMissingItemsSchema,
  restockReturnedParcelSchema,
  setMissingItemReportedSchema,
  updateMissingItemNoteSchema,
} from '#/lib/validation/admin/missing-items'
import type {
  OrderCancellationReason,
  OrderMissingItem,
  OrderSource,
  OrderStatus,
  StaffUser,
} from '#/types/entities'
import { logStaffActivity } from './activity-log'

/**
 * Missing items on returned (failed-delivery) parcels — see migration 0158.
 * Nothing here touches inventory: missing units are simply excluded from
 * what the cancel paths in orders.ts restock.
 */

// Same set that can cancel orders / run the failed-delivery check.
const MANAGE_ROLES = ['super_admin', 'admin', 'manager', 'packer'] as const

type Admin = ReturnType<typeof getSupabaseAdminClient>

export interface OrderMissingItemWithStaff extends OrderMissingItem {
  reported_by_name: string | null
  created_by_name: string | null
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

/** Missing-item rows for one order, with staff names — used by the order
 *  detail page (via getOrderById). */
export async function loadOrderMissingItems(
  admin: Admin,
  orderId: string,
): Promise<OrderMissingItemWithStaff[]> {
  const { data, error } = await admin
    .from('order_missing_items')
    .select('*')
    .eq('order_id', orderId)
  if (error) throw error
  const names = await staffNames(
    admin,
    data.flatMap((r) => [r.reported_by, r.created_by]),
  )
  return data.map((r) => ({
    ...r,
    reported_by_name: r.reported_by ? (names.get(r.reported_by) ?? null) : null,
    created_by_name: r.created_by ? (names.get(r.created_by) ?? null) : null,
  }))
}

/** order_item_id → units recorded missing, for the restock paths. */
export async function loadMissingQuantities(
  admin: Admin,
  orderIds: string[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>()
  for (const chunk of chunkArray(orderIds, 200)) {
    const { data, error } = await admin
      .from('order_missing_items')
      .select('order_item_id, quantity_missing')
      .in('order_id', chunk)
    if (error) throw error
    for (const r of data) result.set(r.order_item_id, r.quantity_missing)
  }
  return result
}

/**
 * Writes the outcome of a parcel check: quantity > 0 upserts the line's
 * record (keeping its reported state, and its note unless a new one is
 * given), 0 removes it. Shared by recordMissingItems and the bulk
 * failed-delivery cancel's "which items came back" checklist.
 */
export async function applyMissingItemCounts(
  admin: Admin,
  staff: StaffUser,
  lines: {
    orderId: string
    orderItemId: string
    variantId: string | null
    quantityMissing: number
    note?: string | null
  }[],
): Promise<void> {
  const toClear = lines.filter((l) => l.quantityMissing === 0)
  const toSet = lines.filter((l) => l.quantityMissing > 0)

  for (const chunk of chunkArray(toClear, 200)) {
    const { error } = await admin
      .from('order_missing_items')
      .delete()
      .in(
        'order_item_id',
        chunk.map((l) => l.orderItemId),
      )
    if (error) throw error
  }
  if (toSet.length === 0) return

  const existing = new Map<string, OrderMissingItem>()
  for (const chunk of chunkArray(toSet, 200)) {
    const { data, error } = await admin
      .from('order_missing_items')
      .select('*')
      .in(
        'order_item_id',
        chunk.map((l) => l.orderItemId),
      )
    if (error) throw error
    for (const r of data) existing.set(r.order_item_id, r)
  }

  const now = new Date().toISOString()
  await Promise.all(
    toSet.map(async (l) => {
      const prev = existing.get(l.orderItemId)
      if (prev) {
        const { error } = await admin
          .from('order_missing_items')
          .update({
            quantity_missing: l.quantityMissing,
            ...(l.note !== undefined ? { note: l.note } : {}),
            updated_at: now,
          })
          .eq('id', prev.id)
        if (error) throw error
      } else {
        const { error } = await admin.from('order_missing_items').insert({
          order_id: l.orderId,
          order_item_id: l.orderItemId,
          variant_id: l.variantId,
          quantity_missing: l.quantityMissing,
          note: l.note ?? null,
          created_by: staff.id,
        })
        if (error) throw error
      }
    }),
  )
}

export const recordMissingItems = createServerFn({ method: 'POST' })
  .validator(recordMissingItemsSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()

    const { data: lines, error } = await admin
      .from('order_items')
      .select(
        'id, variant_id, quantity, product_name_snapshot, variant_label_snapshot',
      )
      .eq('order_id', data.orderId)
    if (error) throw error
    const byId = new Map(lines.map((l) => [l.id, l]))

    const counts = data.items.map((item) => {
      const line = byId.get(item.orderItemId)
      if (!line) throw new Error('That item is not on this order')
      if (item.quantityMissing > line.quantity) {
        throw new Error(
          `Only ${line.quantity} of ${line.product_name_snapshot} were ordered`,
        )
      }
      return {
        orderId: data.orderId,
        orderItemId: line.id,
        variantId: line.variant_id,
        quantityMissing: item.quantityMissing,
        note: item.note,
      }
    })
    await applyMissingItemCounts(admin, staff, counts)

    await logStaffActivity(
      staff,
      'order.missing_items.record',
      'orders',
      data.orderId,
      {
        items: counts.map((c) => {
          const line = byId.get(c.orderItemId)
          return {
            orderItemId: c.orderItemId,
            product: line?.variant_label_snapshot
              ? `${line.product_name_snapshot} (${line.variant_label_snapshot})`
              : line?.product_name_snapshot,
            missing: c.quantityMissing,
            ...(c.note !== undefined ? { note: c.note } : {}),
          }
        }),
      },
    )
    return { ok: true }
  })

export const setMissingItemReported = createServerFn({ method: 'POST' })
  .validator(setMissingItemReportedSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()
    const now = new Date().toISOString()
    if (data.issue === 'different') {
      const { data: row, error } = await admin
        .from('returned_item_checks')
        .update({
          reported: data.reported,
          reported_at: data.reported ? now : null,
          reported_by: data.reported ? staff.id : null,
        })
        .eq('id', data.id)
        .eq('outcome', 'wrong')
        .select('id, order_id, order_item_id')
        .single()
      if (error) throw error
      await logStaffActivity(
        staff,
        data.reported
          ? 'returned_parcel.different_item_reported'
          : 'returned_parcel.different_item_unreported',
        'orders',
        row.order_id,
        { checkId: row.id, orderItemId: row.order_item_id },
      )
      return { ok: true }
    }
    const { data: row, error } = await admin
      .from('order_missing_items')
      .update({
        reported: data.reported,
        reported_at: data.reported ? now : null,
        reported_by: data.reported ? staff.id : null,
        updated_at: now,
      })
      .eq('id', data.id)
      .select('*')
      .single()
    if (error) throw error
    await logStaffActivity(
      staff,
      data.reported
        ? 'order.missing_items.reported'
        : 'order.missing_items.unreported',
      'orders',
      row.order_id,
      { missingItemId: row.id, orderItemId: row.order_item_id },
    )
    return { ok: true }
  })

export const updateMissingItemNote = createServerFn({ method: 'POST' })
  .validator(updateMissingItemNoteSchema)
  .handler(async ({ data }): Promise<OrderMissingItem> => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()
    const { data: row, error } = await admin
      .from('order_missing_items')
      .update({ note: data.note, updated_at: new Date().toISOString() })
      .eq('id', data.id)
      .select('*')
      .single()
    if (error) throw error
    await logStaffActivity(
      staff,
      'order.missing_items.note',
      'orders',
      row.order_id,
      { missingItemId: row.id, note: data.note },
    )
    return row
  })

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

export interface MissingItemsBreakdownRow {
  key: string
  /** Missing + different units. */
  units: number
  differentUnits: number
  valueCents: number
  orders: number
}

/** missing: not in the parcel; different: another item came back instead
 *  (Returns Management > Returned Items, outcome "wrong"). */
export type ReturnIssueKind = 'missing' | 'different'

export interface MissingItemsOrderLine {
  id: string
  issue: ReturnIssueKind
  orderItemId: string
  product: string
  variantLabel: string | null
  /** Units missing, or units that came back as a different item. */
  quantityMissing: number
  unitPriceCents: number
  note: string | null
  reported: boolean
  reportedAt: string | null
  reportedByName: string | null
  /** Different item: who checked it on Returned Items. */
  checkedByName: string | null
}

export interface MissingItemsOrderRow {
  orderId: string
  orderNumber: string
  source: OrderSource
  status: OrderStatus
  cancellationReason: OrderCancellationReason | null
  courier: string
  recordedAt: string
  units: number
  valueCents: number
  /** Every missing and different-item line reported. */
  allReported: boolean
  hasMissing: boolean
  hasDifferent: boolean
  lines: MissingItemsOrderLine[]
}

export interface MissingItemsAnalytics {
  summary: {
    units: number
    valueCents: number
    orders: number
    reportedLines: number
    notReportedLines: number
    reportedUnits: number
    notReportedUnits: number
    missingUnits: number
    missingValueCents: number
    missingOrders: number
    differentUnits: number
    differentValueCents: number
    differentOrders: number
  }
  byChannel: MissingItemsBreakdownRow[]
  byCourier: MissingItemsBreakdownRow[]
  /** Filtered by the reported filter; summary/breakdowns are not. */
  orders: MissingItemsOrderRow[]
}

function breakdown(
  rows: {
    key: string
    units: number
    different: boolean
    valueCents: number
    orderId: string
  }[],
): MissingItemsBreakdownRow[] {
  const map = new Map<
    string,
    {
      units: number
      differentUnits: number
      valueCents: number
      orders: Set<string>
    }
  >()
  for (const r of rows) {
    const cur = map.get(r.key) ?? {
      units: 0,
      differentUnits: 0,
      valueCents: 0,
      orders: new Set<string>(),
    }
    cur.units += r.units
    if (r.different) cur.differentUnits += r.units
    cur.valueCents += r.valueCents
    cur.orders.add(r.orderId)
    map.set(r.key, cur)
  }
  return Array.from(map, ([key, v]) => ({
    key,
    units: v.units,
    differentUnits: v.differentUnits,
    valueCents: v.valueCents,
    orders: v.orders.size,
  })).sort((a, b) => b.units - a.units || b.valueCents - a.valueCents)
}

export const getMissingItemsAnalytics = createServerFn({ method: 'GET' })
  .validator(getMissingItemsAnalyticsSchema)
  .handler(async ({ data }): Promise<MissingItemsAnalytics> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const { start, end } = storeRangeToUtcBounds(data.from, data.to)

    const missing = await fetchAllRows<OrderMissingItem>((offset) =>
      admin
        .from('order_missing_items')
        .select('*')
        .gte('created_at', start)
        .lte('created_at', end)
        .order('created_at', { ascending: false })
        .range(offset, offset + 999),
    )

    // Different item came back (Returned Items, migration 0164), dated by
    // when staff checked it.
    const different = await fetchAllRows<{
      id: string
      order_id: string
      order_item_id: string
      quantity_received: number
      note: string | null
      checked_at: string
      checked_by: string | null
      reported: boolean
      reported_at: string | null
      reported_by: string | null
    }>((offset) =>
      admin
        .from('returned_item_checks')
        .select(
          'id, order_id, order_item_id, quantity_received, note, checked_at, checked_by, reported, reported_at, reported_by',
        )
        .eq('outcome', 'wrong')
        .gte('checked_at', start)
        .lte('checked_at', end)
        .order('checked_at', { ascending: false })
        .range(offset, offset + 999),
    )

    const orderIds = Array.from(
      new Set([
        ...missing.map((m) => m.order_id),
        ...different.map((d) => d.order_id),
      ]),
    )
    const itemIds = Array.from(
      new Set([
        ...missing.map((m) => m.order_item_id),
        ...different.map((d) => d.order_item_id),
      ]),
    )

    const orders = new Map<
      string,
      {
        id: string
        order_number: string
        source: OrderSource
        status: OrderStatus
        cancellation_reason: OrderCancellationReason | null
        shipping_method: string
      }
    >()
    const carriers = new Map<string, string | null>()
    const items = new Map<
      string,
      {
        id: string
        product_name_snapshot: string
        variant_label_snapshot: string | null
        unit_price_cents: number
        quantity: number
      }
    >()

    await Promise.all([
      ...chunkArray(orderIds, 200).map(async (chunk) => {
        const [ordersRes, shipmentsRes] = await Promise.all([
          admin
            .from('orders')
            .select(
              'id, order_number, source, status, cancellation_reason, shipping_method',
            )
            .in('id', chunk),
          admin
            .from('shipments')
            .select('order_id, carrier, created_at')
            .in('order_id', chunk)
            .order('created_at', { ascending: true }),
        ])
        if (ordersRes.error) throw ordersRes.error
        if (shipmentsRes.error) throw shipmentsRes.error
        for (const o of ordersRes.data) orders.set(o.id, o)
        // Latest shipment with a carrier wins.
        for (const s of shipmentsRes.data) {
          if (s.carrier || !carriers.has(s.order_id)) {
            carriers.set(s.order_id, s.carrier)
          }
        }
      }),
      ...chunkArray(itemIds, 200).map(async (chunk) => {
        const { data: rows, error } = await admin
          .from('order_items')
          .select(
            'id, product_name_snapshot, variant_label_snapshot, unit_price_cents, quantity',
          )
          .in('id', chunk)
        if (error) throw error
        for (const i of rows) items.set(i.id, i)
      }),
    ])

    const names = await staffNames(
      admin,
      missing.map((m) => m.reported_by),
    )

    const summary = {
      units: 0,
      valueCents: 0,
      orders: orderIds.length,
      reportedLines: 0,
      notReportedLines: 0,
      reportedUnits: 0,
      notReportedUnits: 0,
      missingUnits: 0,
      missingValueCents: 0,
      missingOrders: 0,
      differentUnits: 0,
      differentValueCents: 0,
      differentOrders: 0,
    }
    const missingOrderIds = new Set<string>()
    const differentOrderIds = new Set<string>()
    const channelRows: Parameters<typeof breakdown>[0] = []
    const courierRows: Parameters<typeof breakdown>[0] = []
    const orderRows = new Map<string, MissingItemsOrderRow>()

    for (const m of missing) {
      const order = orders.get(m.order_id)
      const item = items.get(m.order_item_id)
      if (!order || !item) continue
      const valueCents = item.unit_price_cents * m.quantity_missing
      const courier = normalizeCarrier(
        carriers.get(m.order_id),
        order.shipping_method,
      )

      summary.units += m.quantity_missing
      summary.valueCents += valueCents
      summary.missingUnits += m.quantity_missing
      summary.missingValueCents += valueCents
      missingOrderIds.add(order.id)
      if (m.reported) {
        summary.reportedLines += 1
        summary.reportedUnits += m.quantity_missing
      } else {
        summary.notReportedLines += 1
        summary.notReportedUnits += m.quantity_missing
      }
      channelRows.push({
        key: order.source,
        units: m.quantity_missing,
        different: false,
        valueCents,
        orderId: order.id,
      })
      courierRows.push({
        key: courier,
        units: m.quantity_missing,
        different: false,
        valueCents,
        orderId: order.id,
      })

      const row = orderRows.get(order.id) ?? {
        orderId: order.id,
        orderNumber: order.order_number,
        source: order.source,
        status: order.status,
        cancellationReason: order.cancellation_reason,
        courier,
        recordedAt: m.created_at,
        units: 0,
        valueCents: 0,
        allReported: true,
        hasMissing: false,
        hasDifferent: false,
        lines: [],
      }
      row.units += m.quantity_missing
      row.valueCents += valueCents
      row.allReported = row.allReported && m.reported
      row.hasMissing = true
      if (m.created_at > row.recordedAt) row.recordedAt = m.created_at
      row.lines.push({
        id: m.id,
        issue: 'missing',
        orderItemId: m.order_item_id,
        product: item.product_name_snapshot,
        variantLabel: item.variant_label_snapshot,
        quantityMissing: m.quantity_missing,
        unitPriceCents: item.unit_price_cents,
        note: m.note,
        reported: m.reported,
        reportedAt: m.reported_at,
        reportedByName: m.reported_by
          ? (names.get(m.reported_by) ?? null)
          : null,
        checkedByName: null,
      })
      orderRows.set(order.id, row)
    }

    const checkerNames = await staffNames(
      admin,
      different.flatMap((d) => [d.checked_by, d.reported_by]),
    )
    for (const d of different) {
      const order = orders.get(d.order_id)
      const item = items.get(d.order_item_id)
      if (!order || !item) continue
      const units = Math.max(1, item.quantity - d.quantity_received)
      const valueCents = item.unit_price_cents * units
      const courier = normalizeCarrier(
        carriers.get(d.order_id),
        order.shipping_method,
      )
      summary.units += units
      summary.valueCents += valueCents
      summary.differentUnits += units
      summary.differentValueCents += valueCents
      differentOrderIds.add(order.id)
      if (d.reported) {
        summary.reportedLines += 1
        summary.reportedUnits += units
      } else {
        summary.notReportedLines += 1
        summary.notReportedUnits += units
      }
      channelRows.push({
        key: order.source,
        units,
        different: true,
        valueCents,
        orderId: order.id,
      })
      courierRows.push({
        key: courier,
        units,
        different: true,
        valueCents,
        orderId: order.id,
      })
      const row = orderRows.get(order.id) ?? {
        orderId: order.id,
        orderNumber: order.order_number,
        source: order.source,
        status: order.status,
        cancellationReason: order.cancellation_reason,
        courier,
        recordedAt: d.checked_at,
        units: 0,
        valueCents: 0,
        allReported: true,
        hasMissing: false,
        hasDifferent: false,
        lines: [],
      }
      row.units += units
      row.valueCents += valueCents
      row.hasDifferent = true
      row.allReported = row.allReported && d.reported
      if (d.checked_at > row.recordedAt) row.recordedAt = d.checked_at
      row.lines.push({
        id: d.id,
        issue: 'different',
        orderItemId: d.order_item_id,
        product: item.product_name_snapshot,
        variantLabel: item.variant_label_snapshot,
        quantityMissing: units,
        unitPriceCents: item.unit_price_cents,
        note: d.note,
        reported: d.reported,
        reportedAt: d.reported_at,
        reportedByName: d.reported_by
          ? (checkerNames.get(d.reported_by) ?? null)
          : null,
        checkedByName: d.checked_by
          ? (checkerNames.get(d.checked_by) ?? null)
          : null,
      })
      orderRows.set(order.id, row)
    }
    summary.orders = orderRows.size
    summary.missingOrders = missingOrderIds.size
    summary.differentOrders = differentOrderIds.size

    const ordersList = Array.from(orderRows.values())
      .filter((o) =>
        data.issue === 'missing'
          ? o.hasMissing
          : data.issue === 'different'
            ? o.hasDifferent
            : true,
      )
      .filter((o) =>
        data.reported === 'all'
          ? true
          : data.reported === 'reported'
            ? o.allReported
            : !o.allReported,
      )
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))

    return {
      summary,
      byChannel: breakdown(channelRows),
      byCourier: breakdown(courierRows),
      orders: ordersList,
    }
  })

/**
 * A TikTok Shop / Shopee order the platform cancelled after it was packed
 * or shipped skips the automatic restock (restock_pending_since, migration
 * 0161). Once staff have the parcel in hand they confirm what came back:
 * returned units go back into stock, the rest are recorded on Missing
 * Items, and the hold is cleared. The hold is claimed first so a double
 * submit can never restock twice.
 */
export const restockReturnedParcel = createServerFn({ method: 'POST' })
  .validator(restockReturnedParcelSchema)
  .handler(async ({ data }): Promise<{ restockedUnits: number }> => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()

    const { data: lines, error } = await admin
      .from('order_items')
      .select(
        'id, variant_id, quantity, product_name_snapshot, variant_label_snapshot',
      )
      .eq('order_id', data.orderId)
    if (error) throw error
    const returnedById = new Map(
      data.items.map((i) => [i.orderItemId, i.returnedQuantity]),
    )
    for (const line of lines) {
      const returned = returnedById.get(line.id)
      if (returned === undefined) {
        throw new Error('Count every item on the order before restocking')
      }
      if (returned > line.quantity) {
        throw new Error(
          `Only ${line.quantity} of ${line.product_name_snapshot} were ordered`,
        )
      }
    }
    if (returnedById.size !== lines.length) {
      throw new Error('That item is not on this order')
    }

    const { data: claimed, error: claimError } = await admin
      .from('orders')
      .update({ restock_pending_since: null })
      .eq('id', data.orderId)
      .not('restock_pending_since', 'is', null)
      .select('id')
    if (claimError) throw claimError
    if (claimed.length === 0) {
      throw new Error('This parcel was already restocked')
    }

    // Lines already checked on Returns Management put their own units back
    // (0164); only the rest is restocked here.
    const { data: itemChecks, error: itemChecksError } = await admin
      .from('returned_item_checks')
      .select('order_item_id, restocked_quantity')
      .eq('order_id', data.orderId)
      .eq('kind', 'rts')
    const restockedByLine = new Map(
      (itemChecksError ? [] : itemChecks).map((c) => [
        c.order_item_id,
        c.restocked_quantity,
      ]),
    )
    const toRestock = lines
      .map((l) => ({
        line: l,
        qty: Math.max(
          0,
          (returnedById.get(l.id) ?? 0) - (restockedByLine.get(l.id) ?? 0),
        ),
      }))
      .filter(
        (
          r,
        ): r is { line: typeof r.line & { variant_id: string }; qty: number } =>
          r.qty > 0 && r.line.variant_id !== null,
      )
    await Promise.all(
      toRestock.map(async ({ line, qty }) => {
        const { error: rpcError } = await admin.rpc('restock_variant_stock', {
          p_variant_id: line.variant_id,
          p_quantity: qty,
          p_reference_type: 'parcel_returned',
          p_reference_id: data.orderId,
        })
        if (rpcError) throw rpcError
      }),
    )
    await Promise.all(
      lines.map(async (l) => {
        const { error: lineError } = await admin
          .from('order_items')
          .update({ returned_quantity: returnedById.get(l.id) ?? 0 })
          .eq('id', l.id)
        if (lineError) throw lineError
      }),
    )
    await applyMissingItemCounts(
      admin,
      staff,
      lines.map((l) => ({
        orderId: data.orderId,
        orderItemId: l.id,
        variantId: l.variant_id,
        quantityMissing: l.quantity - (returnedById.get(l.id) ?? 0),
      })),
    )

    const restockedUnits = toRestock.reduce((sum, r) => sum + r.qty, 0)
    await logStaffActivity(
      staff,
      'order.parcel_restock',
      'orders',
      data.orderId,
      {
        restockedUnits,
        items: lines.map((l) => ({
          orderItemId: l.id,
          product: l.variant_label_snapshot
            ? `${l.product_name_snapshot} (${l.variant_label_snapshot})`
            : l.product_name_snapshot,
          ordered: l.quantity,
          returned: returnedById.get(l.id) ?? 0,
        })),
      },
    )
    return { restockedUnits }
  })

export interface PendingRestockOrder {
  id: string
  orderNumber: string
  source: OrderSource
  cancelledAt: string | null
  pendingSince: string
  units: number
  items: string[]
}

/** Platform-cancelled parcels still waiting for staff to confirm what came
 *  back — oldest first. Small by nature (cleared as parcels are opened). */
export const listPendingRestockOrders = createServerFn({
  method: 'GET',
}).handler(async (): Promise<PendingRestockOrder[]> => {
  await requireStaff([...MANAGE_ROLES])
  const admin = getSupabaseAdminClient()
  const orders = await fetchAllRows((offset) =>
    admin
      .from('orders')
      .select(
        'id, order_number, source, cancelled_at, restock_pending_since, order_items(quantity, product_name_snapshot, variant_label_snapshot)',
      )
      .not('restock_pending_since', 'is', null)
      .order('restock_pending_since', { ascending: true })
      .range(offset, offset + 999),
  )
  return orders.map((o) => ({
    id: o.id,
    orderNumber: o.order_number,
    source: o.source,
    cancelledAt: o.cancelled_at,
    pendingSince: o.restock_pending_since ?? '',
    units: o.order_items.reduce((sum, i) => sum + i.quantity, 0),
    items: o.order_items.map(
      (i) =>
        `${i.quantity}× ${i.product_name_snapshot}${i.variant_label_snapshot ? ` (${i.variant_label_snapshot})` : ''}`,
    ),
  }))
})
