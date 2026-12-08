/**
 * Admin > Marketing > Gift Cards. Staff create cards (the system picks the
 * card number), see balances, disable/re-enable a card, and see which
 * orders used each one. Balances themselves are never edited here: they
 * change only through checkout and the Postgres functions in
 * 0149_gift_cards.sql.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { generateGiftCardCode } from '#/lib/gift-cards/gift-card'
import { logStaffActivity } from './activity-log'

const MANAGE_ROLES = ['super_admin', 'admin', 'manager'] as const

export interface AdminGiftCard {
  id: string
  code: string
  initialCents: number
  balanceCents: number
  status: 'active' | 'disabled'
  recipientName: string | null
  note: string | null
  createdAt: string
  createdByName: string | null
  /** Orders that used it (held, captured or restored). */
  timesUsed: number
}

export interface GiftCardUsageRow {
  id: string
  status: 'held' | 'captured' | 'released' | 'restored'
  amountCents: number
  forfeitedCents: number
  shortfallCents: number
  createdAt: string
  orderId: string | null
  orderNumber: string | null
  orderStatus: string | null
}

export const listGiftCards = createServerFn({ method: 'GET' })
  .validator(z.object({ q: z.string().trim().max(60).optional() }))
  .handler(async ({ data }): Promise<AdminGiftCard[]> => {
    await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()

    let query = admin
      .from('gift_cards')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500)
    const q = data.q?.replace(/[\s-]/g, '').replace(/[%_,()]/g, '')
    if (q) {
      query = query.or(
        `code.ilike.%${q.toUpperCase()}%,recipient_name.ilike.%${q}%,note.ilike.%${q}%`,
      )
    }
    const { data: cards, error } = await query
    if (error) throw error

    const ids = cards.map((c) => c.id)
    const staffIds = [
      ...new Set(
        cards.map((c) => c.created_by).filter((v): v is string => !!v),
      ),
    ]
    const [
      { data: uses, error: usesError },
      { data: staff, error: staffError },
    ] = await Promise.all([
      ids.length > 0
        ? admin
            .from('gift_card_redemptions')
            .select('gift_card_id, status')
            .in('gift_card_id', ids)
            .neq('status', 'released')
        : Promise.resolve({ data: [], error: null }),
      staffIds.length > 0
        ? admin.from('staff_users').select('id, full_name').in('id', staffIds)
        : Promise.resolve({ data: [], error: null }),
    ])
    if (usesError) throw usesError
    if (staffError) throw staffError
    const useCount = new Map<string, number>()
    for (const u of uses) {
      useCount.set(u.gift_card_id, (useCount.get(u.gift_card_id) ?? 0) + 1)
    }
    const staffName = new Map(
      staff.map((s: { id: string; full_name: string | null }) => [
        s.id,
        s.full_name,
      ]),
    )

    return cards.map((c) => ({
      id: c.id,
      code: c.code,
      initialCents: c.initial_cents,
      balanceCents: c.balance_cents,
      status: c.status,
      recipientName: c.recipient_name,
      note: c.note,
      createdAt: c.created_at,
      createdByName: c.created_by
        ? (staffName.get(c.created_by) ?? null)
        : null,
      timesUsed: useCount.get(c.id) ?? 0,
    }))
  })

export const createGiftCards = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      amountCents: z.number().int().min(100).max(10_000_000),
      quantity: z.number().int().min(1).max(20).default(1),
      recipientName: z.string().trim().max(120).optional(),
      note: z.string().trim().max(500).optional(),
    }),
  )
  .handler(async ({ data }): Promise<{ codes: string[] }> => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()

    const codes: string[] = []
    for (let i = 0; i < data.quantity; i++) {
      // 80 random bits: a clash is practically impossible, but the unique
      // constraint is the real guarantee — retry on one.
      for (let attempt = 0; ; attempt++) {
        const code = generateGiftCardCode()
        const { data: card, error } = await admin
          .from('gift_cards')
          .insert({
            code,
            initial_cents: data.amountCents,
            balance_cents: data.amountCents,
            recipient_name: data.recipientName || null,
            note: data.note || null,
            created_by: staff.id,
          })
          .select('id')
          .single()
        if (!error) {
          codes.push(code)
          await logStaffActivity(
            staff,
            'gift_card.create',
            'gift_cards',
            card.id,
            {
              amountCents: data.amountCents,
              last4: code.slice(-4),
            },
          )
          break
        }
        if (error.code !== '23505' || attempt >= 4) throw error
      }
    }
    return { codes }
  })

export const setGiftCardStatus = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      id: z.string().uuid(),
      status: z.enum(['active', 'disabled']),
    }),
  )
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()
    const disabling = data.status === 'disabled'
    const { error } = await admin
      .from('gift_cards')
      .update({
        status: data.status,
        disabled_at: disabling ? new Date().toISOString() : null,
        disabled_by: disabling ? staff.id : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', data.id)
    if (error) throw error
    await logStaffActivity(
      staff,
      disabling ? 'gift_card.disable' : 'gift_card.enable',
      'gift_cards',
      data.id,
    )
    return { ok: true }
  })

export const getGiftCardUsage = createServerFn({ method: 'GET' })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<GiftCardUsageRow[]> => {
    await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()
    const { data: rows, error } = await admin
      .from('gift_card_redemptions')
      .select('*')
      .eq('gift_card_id', data.id)
      .order('created_at', { ascending: false })
    if (error) throw error
    const orderIds = [
      ...new Set(rows.map((r) => r.order_id).filter((v): v is string => !!v)),
    ]
    const { data: orders, error: ordersError } =
      orderIds.length > 0
        ? await admin
            .from('orders')
            .select('id, order_number, status')
            .in('id', orderIds)
        : { data: [], error: null }
    if (ordersError) throw ordersError
    const orderById = new Map(orders.map((o) => [o.id, o]))
    return rows.map((r) => {
      const order = r.order_id ? orderById.get(r.order_id) : undefined
      return {
        id: r.id,
        status: r.status,
        amountCents: r.amount_cents,
        forfeitedCents: Math.max(0, r.debited_cents - r.amount_cents),
        shortfallCents: r.shortfall_cents,
        createdAt: r.created_at,
        orderId: r.order_id,
        orderNumber: order?.order_number ?? null,
        orderStatus: order?.status ?? null,
      }
    })
  })
