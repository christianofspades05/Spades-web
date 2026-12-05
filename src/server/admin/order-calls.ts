import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { logStaffActivity } from './activity-log'

/**
 * The admin "To Call" list: orders staff must phone the customer about
 * (e.g. an item ran out and they need to pick another size or drop it).
 * An order is on the list while orders.call_needed_since is set; every
 * unanswered call is an order_call_attempts row (0146). Attempts only
 * count from when the order was put on the list, so an older, resolved
 * round of calls never carries over.
 */

/** After this many unanswered calls staff may cancel the order. */
export const CALL_ATTEMPTS_BEFORE_CANCEL = 3

export interface CallAttempt {
  id: string
  note: string | null
  createdAt: string
  staffName: string | null
}

export interface OrderCallState {
  onList: boolean
  since: string | null
  reason: string | null
  attempts: CallAttempt[]
}

export interface CallListRow {
  orderId: string
  orderNumber: string
  status: string
  isCod: boolean
  totalCents: number
  customerName: string | null
  phone: string | null
  items: string[]
  reason: string | null
  since: string
  attempts: CallAttempt[]
}

type Admin = ReturnType<typeof getSupabaseAdminClient>

const orderIdSchema = z.object({ orderId: z.string().uuid() })
const noteSchema = z.string().trim().max(500).optional()

async function attemptsByOrder(
  admin: Admin,
  orders: { id: string; call_needed_since: string | null }[],
): Promise<Map<string, CallAttempt[]>> {
  const result = new Map<string, CallAttempt[]>()
  const listed = orders.filter((o) => o.call_needed_since)
  if (listed.length === 0) return result

  const { data: rows, error } = await admin
    .from('order_call_attempts')
    .select('id, order_id, note, created_at, created_by')
    .in(
      'order_id',
      listed.map((o) => o.id),
    )
    .order('created_at', { ascending: true })
  if (error) throw error

  const staffIds = [
    ...new Set(
      rows.map((r) => r.created_by).filter((id): id is string => !!id),
    ),
  ]
  const staffNames = new Map<string, string>()
  if (staffIds.length > 0) {
    const { data: staff, error: staffError } = await admin
      .from('staff_users')
      .select('auth_user_id, full_name')
      .in('auth_user_id', staffIds)
    if (staffError) throw staffError
    for (const s of staff) staffNames.set(s.auth_user_id, s.full_name)
  }

  const sinceById = new Map(listed.map((o) => [o.id, o.call_needed_since!]))
  for (const row of rows) {
    const since = sinceById.get(row.order_id)
    if (!since || row.created_at < since) continue
    const list = result.get(row.order_id) ?? []
    list.push({
      id: row.id,
      note: row.note,
      createdAt: row.created_at,
      staffName: row.created_by
        ? (staffNames.get(row.created_by) ?? null)
        : null,
    })
    result.set(row.order_id, list)
  }
  return result
}

export const listCallList = createServerFn({ method: 'GET' }).handler(
  async (): Promise<CallListRow[]> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()

    const { data: orders, error } = await admin
      .from('orders')
      .select(
        'id, order_number, status, is_cod, total_cents, shipping_address, call_needed_since, call_reason, customer:customers(full_name), order_items(product_name_snapshot, variant_label_snapshot, quantity)',
      )
      .not('call_needed_since', 'is', null)
      .not('status', 'in', '(cancelled,failed)')
      .order('call_needed_since', { ascending: true })
      .limit(500)
    if (error) throw error

    const attempts = await attemptsByOrder(admin, orders)

    return orders.map((o) => {
      const address = o.shipping_address as unknown as {
        phone?: string
        fullName?: string
        full_name?: string
      }
      const customer = o.customer as { full_name: string | null } | null
      return {
        orderId: o.id,
        orderNumber: o.order_number,
        status: o.status,
        isCod: o.is_cod,
        totalCents: o.total_cents,
        customerName:
          customer?.full_name ?? address.fullName ?? address.full_name ?? null,
        phone: address.phone ?? null,
        items: (
          o.order_items as {
            product_name_snapshot: string
            variant_label_snapshot: string | null
            quantity: number
          }[]
        ).map(
          (i) =>
            `${i.product_name_snapshot}${i.variant_label_snapshot ? ` (${i.variant_label_snapshot})` : ''} ×${i.quantity}`,
        ),
        reason: o.call_reason,
        since: o.call_needed_since,
        attempts: attempts.get(o.id) ?? [],
      }
    })
  },
)

export const getOrderCallState = createServerFn({ method: 'GET' })
  .validator(orderIdSchema)
  .handler(async ({ data }): Promise<OrderCallState> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const { data: order, error } = await admin
      .from('orders')
      .select('id, call_needed_since, call_reason')
      .eq('id', data.orderId)
      .single()
    if (error) throw error
    const attempts = await attemptsByOrder(admin, [order])
    return {
      onList: order.call_needed_since !== null,
      since: order.call_needed_since,
      reason: order.call_reason,
      attempts: attempts.get(order.id) ?? [],
    }
  })

/** Puts the order on the To Call list (no-op on the date if it's already
 *  there; the reason is updated when given). */
export const addOrderToCallList = createServerFn({ method: 'POST' })
  .validator(orderIdSchema.extend({ reason: noteSchema }))
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const staff = await requireStaff()
    const admin = getSupabaseAdminClient()
    await ensureOnList(admin, data.orderId, data.reason)
    await logStaffActivity(
      staff,
      'order.call_list_add',
      'orders',
      data.orderId,
      {
        reason: data.reason ?? null,
      },
    )
    return { ok: true }
  })

async function ensureOnList(admin: Admin, orderId: string, reason?: string) {
  const { data: order, error } = await admin
    .from('orders')
    .select('call_needed_since')
    .eq('id', orderId)
    .single()
  if (error) throw error
  const update: { call_needed_since?: string; call_reason?: string } = {}
  if (!order.call_needed_since)
    update.call_needed_since = new Date().toISOString()
  if (reason) update.call_reason = reason
  if (Object.keys(update).length === 0) return
  const { error: updateError } = await admin
    .from('orders')
    .update(update)
    .eq('id', orderId)
  if (updateError) throw updateError
}

/** Logs one unanswered call. Puts the order on the list first if it isn't
 *  already, so "No answer" from the order page is all staff need to do. */
export const logUnansweredCall = createServerFn({ method: 'POST' })
  .validator(orderIdSchema.extend({ note: noteSchema, reason: noteSchema }))
  .handler(async ({ data }): Promise<{ attempts: number }> => {
    const staff = await requireStaff()
    const admin = getSupabaseAdminClient()
    await ensureOnList(admin, data.orderId, data.reason)

    const { error } = await admin.from('order_call_attempts').insert({
      order_id: data.orderId,
      created_by: staff.auth_user_id,
      note: data.note || null,
    })
    if (error) throw error

    const { data: order, error: orderError } = await admin
      .from('orders')
      .select('id, call_needed_since')
      .eq('id', data.orderId)
      .single()
    if (orderError) throw orderError
    const attempts = (await attemptsByOrder(admin, [order])).get(order.id) ?? []

    await logStaffActivity(
      staff,
      'order.call_unanswered',
      'orders',
      data.orderId,
      {
        attempt: attempts.length,
        note: data.note ?? null,
      },
    )
    return { attempts: attempts.length }
  })

/** Customer was reached (or the call is no longer needed) — takes the order
 *  off the To Call list. */
export const resolveOrderCall = createServerFn({ method: 'POST' })
  .validator(orderIdSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const staff = await requireStaff()
    const admin = getSupabaseAdminClient()
    const { error } = await admin
      .from('orders')
      .update({ call_needed_since: null })
      .eq('id', data.orderId)
    if (error) throw error
    await logStaffActivity(staff, 'order.call_resolved', 'orders', data.orderId)
    return { ok: true }
  })

/** For the sidebar badge. */
export const countCallList = createServerFn({ method: 'GET' }).handler(
  async (): Promise<number> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const { count, error } = await admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .not('call_needed_since', 'is', null)
      .not('status', 'in', '(cancelled,failed)')
    if (error) throw error
    return count ?? 0
  },
)
