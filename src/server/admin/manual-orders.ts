import { randomUUID } from 'node:crypto'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { chargedItemAmounts } from '#/lib/creators/money'
import type { OrderShippingAddress } from '#/lib/checkout/shipping-address'
import type { StaffRole } from '#/types/entities'
import { logStaffActivity } from './activity-log'

/**
 * Manual orders (orders.source = 'admin'): sales staff record by hand for
 * friends or special customers, with a custom total. Items are priced at
 * today's catalog price; the gap to the custom total is stored as a
 * discount (or as shipping when the total is higher), so revenue, COGS and
 * profit reports stay consistent with every other order. Stock goes
 * through the same reserve/commit RPCs as checkout.
 *
 * A customer without an email gets a placeholder address on the reserved
 * `.invalid` domain (customers.email is required); sendEmail never sends
 * to those.
 */

const MANAGE_ROLES: StaffRole[] = ['super_admin', 'admin', 'manager']
export const MANUAL_ORDER_EMAIL_DOMAIN = 'manual.spades.invalid'

const BRANDS = ['spades', 'aspire365', 'ysrael'] as const
const PAYMENT_METHODS = ['cash', 'gcash', 'bank_transfer', 'other'] as const

export const createManualOrderSchema = z.object({
  customerName: z.string().trim().min(1, 'Enter the customer name').max(200),
  phone: z.string().trim().max(50).optional(),
  email: z
    .string()
    .trim()
    .max(320)
    .optional()
    .refine((v) => !v || z.string().email().safeParse(v).success, {
      message: 'Enter a valid email or leave it blank',
    }),
  address: z.string().trim().max(500).optional(),
  brand: z.enum(BRANDS),
  items: z
    .array(
      z.object({
        variantId: z.string().uuid(),
        quantity: z.number().int().min(1).max(999),
      }),
    )
    .min(1, 'Add at least one product')
    .max(100),
  totalCents: z.number().int().min(0).max(100_000_000),
  paid: z.boolean(),
  paymentMethod: z.enum(PAYMENT_METHODS),
  notes: z.string().trim().max(2000).optional(),
})

export interface ManualOrderRow {
  id: string
  orderNumber: string
  placedAt: string
  status: string
  customerName: string | null
  itemCount: number
  subtotalCents: number
  totalCents: number
}

export const listManualOrders = createServerFn({ method: 'GET' }).handler(
  async (): Promise<ManualOrderRow[]> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const { data, error } = await admin
      .from('orders')
      .select(
        'id, order_number, placed_at, status, subtotal_cents, total_cents, customer:customers(full_name), order_items(quantity)',
      )
      .eq('source', 'admin')
      .order('placed_at', { ascending: false })
      .limit(300)
    if (error) throw error
    return data.map((o) => ({
      id: o.id,
      orderNumber: o.order_number,
      placedAt: o.placed_at,
      status: o.status,
      customerName:
        (o.customer as { full_name: string | null } | null)?.full_name ?? null,
      itemCount: (o.order_items as { quantity: number }[]).reduce(
        (sum, i) => sum + i.quantity,
        0,
      ),
      subtotalCents: o.subtotal_cents,
      totalCents: o.total_cents,
    }))
  },
)

type Admin = ReturnType<typeof getSupabaseAdminClient>

async function findOrCreateCustomer(
  admin: Admin,
  input: { name: string; phone?: string; email?: string },
): Promise<string> {
  if (input.email) {
    // customers_email_key is unique on lower(email) — match case-insensitively
    // or an existing customer would be missed and the insert would fail.
    const { data: existing, error } = await admin
      .from('customers')
      .select('id')
      .ilike('email', input.email.replace(/[%_\\]/g, '\\$&'))
      .maybeSingle()
    if (error) throw error
    if (existing) return existing.id
  }
  const email =
    input.email ||
    `manual-${randomUUID().slice(0, 8)}@${MANUAL_ORDER_EMAIL_DOMAIN}`
  const { data: created, error: insertError } = await admin
    .from('customers')
    .insert({
      email,
      full_name: input.name,
      phone: input.phone || null,
      is_guest: true,
    })
    .select('id')
    .single()
  if (insertError) throw insertError
  return created.id
}

export const createManualOrder = createServerFn({ method: 'POST' })
  .validator(createManualOrderSchema)
  .handler(async ({ data }): Promise<{ id: string; orderNumber: string }> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    // Merge duplicate lines of the same variant.
    const quantities = new Map<string, number>()
    for (const item of data.items) {
      quantities.set(
        item.variantId,
        (quantities.get(item.variantId) ?? 0) + item.quantity,
      )
    }
    const variantIds = [...quantities.keys()]

    const { data: variants, error: variantsError } = await admin
      .from('product_variants')
      .select(
        'id, sku, size, color, style, price_cents, cost_cents, product:products(name, brand)',
      )
      .in('id', variantIds)
    if (variantsError) throw variantsError
    if (variants.length !== variantIds.length) {
      throw new Error(
        'One of the products no longer exists. Refresh and try again.',
      )
    }

    const lines = variantIds.map((id) => {
      const v = variants.find((x) => x.id === id)!
      const product = v.product as { name: string; brand: string }
      return {
        variantId: id,
        quantity: quantities.get(id)!,
        unitPriceCents: v.price_cents,
        costCents: v.cost_cents,
        name: product.name,
        label: [v.size, v.color, v.style].filter(Boolean).join(' / ') || null,
        sku: v.sku ?? '',
      }
    })

    const subtotalCents = lines.reduce(
      (sum, l) => sum + l.unitPriceCents * l.quantity,
      0,
    )
    const discountCents = Math.max(0, subtotalCents - data.totalCents)
    const shippingCents = Math.max(0, data.totalCents - subtotalCents)
    const charged = chargedItemAmounts(
      subtotalCents,
      discountCents,
      lines.map((l) => ({
        subtotal: l.unitPriceCents * l.quantity,
        discount: l.unitPriceCents * l.quantity,
      })),
    )

    const orderId = randomUUID()
    const reserved: {
      variantId: string
      quantity: number
      committed: boolean
    }[] = []
    async function unwind() {
      for (const r of reserved) {
        await admin.rpc(
          r.committed ? 'restock_variant_stock' : 'release_variant_stock',
          {
            p_variant_id: r.variantId,
            p_quantity: r.quantity,
            p_reference_type: 'manual_order_unwind',
            p_reference_id: orderId,
          },
        )
      }
    }

    let orderInserted = false
    try {
      for (const line of lines) {
        const { data: ok, error } = await admin.rpc('reserve_variant_stock', {
          p_variant_id: line.variantId,
          p_quantity: line.quantity,
          p_reference_type: 'manual_order',
          p_reference_id: orderId,
        })
        if (error || !ok) {
          throw new Error(
            `Not enough stock for "${line.name}"${line.label ? ` (${line.label})` : ''}.`,
          )
        }
        const entry = {
          variantId: line.variantId,
          quantity: line.quantity,
          committed: false,
        }
        reserved.push(entry)
        if (data.paid) {
          const { error: commitError } = await admin.rpc(
            'commit_variant_stock',
            {
              p_variant_id: line.variantId,
              p_quantity: line.quantity,
              p_reference_type: 'manual_order',
              p_reference_id: orderId,
            },
          )
          if (commitError) throw commitError
          entry.committed = true
        }
      }

      const customerId = await findOrCreateCustomer(admin, {
        name: data.customerName,
        phone: data.phone,
        email: data.email,
      })

      const shippingAddress: OrderShippingAddress = {
        email: data.email ?? '',
        recipientName: data.customerName,
        phone: data.phone ?? '',
        country: 'PH',
        region: '',
        province: '',
        city: '',
        barangay: '',
        postalCode: null,
        addressLine1: data.address ?? '',
        addressLine2: null,
        landmark: null,
      }

      const { data: order, error: orderError } = await admin
        .from('orders')
        .insert({
          id: orderId,
          customer_id: customerId,
          source: 'admin',
          brand: data.brand,
          status: data.paid ? 'paid' : 'pending_payment',
          is_cod: !data.paid,
          subtotal_cents: subtotalCents,
          discount_cents: discountCents,
          shipping_cents: shippingCents,
          total_cents: data.totalCents,
          shipping_address: shippingAddress as unknown as Record<
            string,
            unknown
          >,
          notes: data.notes || null,
        })
        .select('id, order_number')
        .single()
      if (orderError) throw orderError
      orderInserted = true

      const { error: itemsError } = await admin.from('order_items').insert(
        lines.map((l, i) => ({
          order_id: orderId,
          variant_id: l.variantId,
          product_name_snapshot: l.name,
          variant_label_snapshot: l.label,
          sku_snapshot: l.sku,
          unit_price_cents: l.unitPriceCents,
          quantity: l.quantity,
          line_subtotal_cents: l.unitPriceCents * l.quantity,
          line_discount_cents: charged[i].chargedDiscountCents,
          line_total_cents:
            l.unitPriceCents * l.quantity - charged[i].chargedDiscountCents,
          charged_product_cents: charged[i].chargedProductCents,
          charged_discount_cents: charged[i].chargedDiscountCents,
          unit_cost_cents_snapshot: l.costCents,
        })),
      )
      if (itemsError) throw itemsError

      const now = new Date().toISOString()
      const { error: paymentError } = await admin.from('payments').insert({
        order_id: orderId,
        provider: data.paid
          ? data.paymentMethod === 'cash'
            ? 'other'
            : data.paymentMethod
          : 'cod',
        idempotency_key: `manual-${orderId}`,
        status: data.paid ? 'captured' : 'pending',
        amount_cents: data.totalCents,
        captured_at: data.paid ? now : null,
        raw_payload: { manual: true, method: data.paymentMethod },
      })
      if (paymentError) throw paymentError

      await logStaffActivity(staff, 'order.manual_create', 'orders', orderId, {
        customerName: data.customerName,
        items: data.items,
        subtotalCents,
        totalCents: data.totalCents,
        paid: data.paid,
      })

      return { id: order.id, orderNumber: order.order_number }
    } catch (err) {
      if (orderInserted) {
        await admin.from('orders').delete().eq('id', orderId)
      }
      await unwind()
      throw err
    }
  })
