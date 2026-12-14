/**
 * 2nd-purchase email. Daily cron target (cron-job.org, like birthday.ts —
 * NOT in vercel.json, already at this plan's 2-daily-cron cap), sending
 * `Authorization: Bearer $CRON_SECRET`.
 *
 * Who gets it: a customer whose one and only order was delivered, once
 * enough days have passed since it was placed — 7 for Metro Manila/Luzon,
 * 14 for Visayas/Mindanao and international (longer delivery, so the item
 * has had time to arrive and be worn). Each customer gets it at most once
 * (customers.second_purchase_emailed_at), never after they've already
 * ordered again, and never if their address is in email_unsubscribes.
 * Marketplace orders are skipped: their emails are relay addresses.
 *
 * Only first orders placed within the last BACKLOG_DAYS are considered, so
 * turning this on doesn't email every first-time buyer from years ago.
 *
 * Content/discount come from the `email_automations` row
 * (event_type = 'second_purchase'); the attached discount is a template —
 * each recipient gets a freshly minted single-use code (mint-discount.ts),
 * valid CODE_VALID_DAYS days. Skips entirely if the automation is off.
 */
import { createFileRoute } from '@tanstack/react-router'
import { renderEmailBlocks } from '#/lib/email/blocks'
import { mintPerRecipientDiscount } from '#/lib/email/mint-discount'
import { logEmailSend } from '#/lib/email/log-send'
import { shippingZoneForRegion } from '#/lib/checkout/shipping'
import type { OrderShippingAddress } from '#/lib/checkout/shipping-address'
import type { Brand } from '#/server/storefront/domain'

// Server-only modules are imported dynamically inside the handler — see
// review-requests.ts's comment (route files are in the client route tree).

const DAY_MS = 24 * 60 * 60 * 1000
const BACKLOG_DAYS = 45
const CODE_VALID_DAYS = 7
const MAX_SENDS_PER_RUN = 300
const CHUNK = 100

/** Days to wait after the first order was placed, by destination. */
export function secondPurchaseDelayDays(
  address: Pick<OrderShippingAddress, 'country' | 'region'>,
): number {
  if ((address.country ?? 'PH') !== 'PH') return 14
  const zone = shippingZoneForRegion(address.region)
  return zone === 'metro_manila' || zone === 'luzon' ? 7 : 14
}

function isAuthorized(request: Request): boolean {
  const expected = process.env.CRON_SECRET
  if (!expected) {
    console.error('CRON_SECRET is not set — rejecting all cron requests.')
    return false
  }
  return request.headers.get('authorization') === `Bearer ${expected}`
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

export const Route = createFileRoute('/api/cron/second-purchase')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isAuthorized(request)) {
          return new Response('Unauthorized', { status: 401 })
        }

        const { getSupabaseAdminClient } = await import('#/lib/supabase/admin')
        const { sendEmail, withDisplayName } =
          await import('#/lib/email/resend')
        const { primaryHostnameFor } =
          await import('#/server/storefront/domain')
        const admin = getSupabaseAdminClient()

        const { data: automation, error: automationError } = await admin
          .from('email_automations')
          .select('*')
          .eq('event_type', 'second_purchase')
          .single()
        if (automationError) throw automationError
        if (!automation.is_active) {
          return Response.json({ skipped: 'automation is inactive' })
        }

        const now = Date.now()
        const { data: deliveredOrders, error: ordersError } = await admin
          .from('orders')
          .select('id, customer_id, brand, shipping_address, placed_at')
          .eq('status', 'delivered')
          .not('source', 'in', '(tiktok_shop,shopee,lazada)')
          .gte('placed_at', new Date(now - BACKLOG_DAYS * DAY_MS).toISOString())
          .lte('placed_at', new Date(now - 7 * DAY_MS).toISOString())
          .order('placed_at', { ascending: true })
          .limit(2000)
        if (ordersError) throw ordersError

        // One candidate order per customer, past its region's wait.
        const orderByCustomer = new Map<
          string,
          (typeof deliveredOrders)[number]
        >()
        for (const order of deliveredOrders) {
          if (orderByCustomer.has(order.customer_id)) continue
          const address =
            order.shipping_address as unknown as OrderShippingAddress
          const waitMs = secondPurchaseDelayDays(address) * DAY_MS
          if (new Date(order.placed_at).getTime() > now - waitMs) continue
          orderByCustomer.set(order.customer_id, order)
        }

        let sent = 0
        let skipped = 0
        const failures: { customerId: string; error: string }[] = []

        for (const customerIds of chunks(
          Array.from(orderByCustomer.keys()),
          CHUNK,
        )) {
          if (sent >= MAX_SENDS_PER_RUN) break

          const { data: customers, error: customersError } = await admin
            .from('customers')
            .select('id, email, full_name, second_purchase_emailed_at')
            .in('id', customerIds)
          if (customersError) throw customersError

          // Every order these customers have that still counts (not
          // cancelled/refunded/failed): more than one means they already
          // came back on their own.
          const { data: allOrders, error: allOrdersError } = await admin
            .from('orders')
            .select('customer_id')
            .in('customer_id', customerIds)
            .not('status', 'in', '(cancelled,refunded,failed)')
          if (allOrdersError) throw allOrdersError
          const orderCount = new Map<string, number>()
          for (const o of allOrders) {
            orderCount.set(
              o.customer_id,
              (orderCount.get(o.customer_id) ?? 0) + 1,
            )
          }

          const emails = customers.flatMap((c) => [
            c.email,
            c.email.toLowerCase(),
          ])
          const { data: unsubscribed, error: unsubError } = await admin
            .from('email_unsubscribes')
            .select('email')
            .in('email', emails)
          if (unsubError) throw unsubError
          const unsubscribedSet = new Set(
            unsubscribed.map((u) => u.email.toLowerCase()),
          )

          for (const customer of customers) {
            if (sent >= MAX_SENDS_PER_RUN) break
            if (
              customer.second_purchase_emailed_at ||
              (orderCount.get(customer.id) ?? 0) !== 1 ||
              unsubscribedSet.has(customer.email.toLowerCase())
            ) {
              skipped += 1
              continue
            }
            const order = orderByCustomer.get(customer.id)!
            const address =
              order.shipping_address as unknown as OrderShippingAddress

            try {
              const discount = automation.discount_id
                ? await mintPerRecipientDiscount(
                    admin,
                    automation.discount_id,
                    automation.id,
                    { expiresInDays: CODE_VALID_DAYS },
                  )
                : null

              const host = primaryHostnameFor(order.brand as Brand)
              const shopUrl = host
                ? `https://${host}/products`
                : `${process.env.SITE_URL ?? ''}/products`

              await sendEmail({
                to: customer.email,
                subject: automation.subject,
                from: withDisplayName(
                  'Spades Official',
                  process.env.RESEND_FROM_EMAIL,
                ),
                html: renderEmailBlocks(automation.blocks, {
                  placeholders: {
                    customerFirstName:
                      (customer.full_name ?? address.recipientName).split(
                        ' ',
                      )[0] || 'there',
                    shopUrl,
                  },
                  discount,
                }),
              })

              const { error: updateError } = await admin
                .from('customers')
                .update({
                  second_purchase_emailed_at: new Date().toISOString(),
                })
                .eq('id', customer.id)
              if (updateError) throw updateError

              await logEmailSend(
                admin,
                automation.id,
                customer.email,
                discount?.id ?? null,
              )
              sent += 1
            } catch (err) {
              failures.push({
                customerId: customer.id,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }
        }

        return Response.json({
          candidates: orderByCustomer.size,
          sent,
          skipped,
          failures,
        })
      },
    },
  },
})
