/**
 * Abandoned-cart reminder sequence. Trigger via an external scheduler
 * (cron-job.org, recommended hourly) sending
 * `Authorization: Bearer $CRON_SECRET` — NOT added to vercel.json's cron
 * list, which is already at this Vercel plan's 2-daily-cron cap
 * (review-requests, sync-channels-daily).
 *
 * There can be several `email_automations` rows for event_type =
 * 'abandoned_cart' (e.g. 30 min / 8h / 24h / 48h steps), each with its own
 * delay_hours/content/discount, editable from the admin Email page — see
 * lib/email/blocks.ts for how a row's `blocks` become the email body. Each
 * active row is evaluated independently every run: a cart can receive
 * every step in sequence as it ages past each one's threshold, tracked
 * per-(cart, automation) in cart_abandonment_sends so a later step never
 * gets blocked by an earlier one already having sent. An inactive row is
 * simply skipped, not substituted with some hardcoded fallback.
 */
import { createFileRoute } from '@tanstack/react-router'
import { randomBytes } from 'node:crypto'
import { renderEmailBlocks } from '#/lib/email/blocks'
import { mintPerRecipientDiscount } from '#/lib/email/mint-discount'
import type { MintedDiscount } from '#/lib/email/mint-discount'
import { logEmailSend } from '#/lib/email/log-send'
import { convertCents, effectiveCurrency, formatCents } from '#/lib/utils/money'
import type { ExchangeRates } from '#/lib/utils/money'

// getSupabaseAdminClient and sendEmail are imported dynamically inside the
// handler below, not at the top level — see review-requests.ts's identical
// comment. A `server.handlers` route doesn't get server-only code split
// out of the client bundle the way createServerFn does; a top-level import
// here would leak RESEND_API_KEY-touching code into every visitor's
// browser bundle.

function isAuthorized(request: Request): boolean {
  const expected = process.env.CRON_SECRET
  if (!expected) {
    console.error('CRON_SECRET is not set — rejecting all cron requests.')
    return false
  }
  return request.headers.get('authorization') === `Bearer ${expected}`
}

function generateToken(): string {
  return randomBytes(32).toString('base64url')
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderItemsTable(
  items: {
    name: string
    variantLabel: string | null
    image: string | null
    quantity: number
    lineTotalCents: number
  }[],
  currency: string,
): string {
  const rows = items
    .map(
      (item) => `
        <tr>
          <td style="padding: 8px 0;">
            ${
              item.image
                ? `<img src="${escapeHtml(item.image)}" alt="" width="56" height="56" style="border-radius: 8px; object-fit: cover; vertical-align: middle;" />`
                : ''
            }
            <span style="margin-left: 12px; font-size: 14px; color: #171717; vertical-align: middle;">
              ${escapeHtml(item.name)}${item.variantLabel ? ` <span style="color: #a3a3a3;">(${escapeHtml(item.variantLabel)})</span>` : ''} × ${item.quantity}
            </span>
          </td>
          <td style="padding: 8px 0; font-size: 14px; color: #404040; text-align: right;">
            ${formatCents(item.lineTotalCents, currency)}
          </td>
        </tr>
      `,
    )
    .join('')
  const subtotalCents = items.reduce((sum, i) => sum + i.lineTotalCents, 0)
  return `
    <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">${rows}</table>
    <p style="font-size: 15px; font-weight: 600; text-align: right; margin: 0 0 20px;">
      Subtotal: ${formatCents(subtotalCents, currency)}
    </p>
  `
}

export const Route = createFileRoute('/api/cron/abandoned-cart')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isAuthorized(request)) {
          return new Response('Unauthorized', { status: 401 })
        }

        const siteUrl = process.env.SITE_URL
        if (!siteUrl) {
          return Response.json(
            { error: 'SITE_URL is not configured' },
            { status: 500 },
          )
        }

        const { getSupabaseAdminClient } = await import('#/lib/supabase/admin')
        const { sendEmail, withDisplayName } =
          await import('#/lib/email/resend')
        const admin = getSupabaseAdminClient()

        const [
          { data: automations, error: automationsError },
          { data: unsubs, error: unsubError },
        ] = await Promise.all([
          admin
            .from('email_automations')
            .select('*')
            .eq('event_type', 'abandoned_cart')
            .eq('is_active', true)
            .order('delay_hours', { ascending: true }),
          admin.from('email_unsubscribes').select('email'),
        ])
        if (automationsError) throw automationsError
        if (unsubError) throw unsubError
        if (automations.length === 0) {
          return Response.json({ skipped: 'no active abandoned-cart steps' })
        }

        const unsubscribed = new Set(unsubs.map((u) => u.email))

        // Fetched once up front, not per cart — carts.currency holds
        // whatever display currency the customer was actually shopping in
        // (set from the same CurrencyContext selection checkout uses), but
        // cart_items.price_cents_snapshot is always plain PHP
        // product_variants.price_cents (see server/cart/internal.ts) —
        // needs converting before display, same as checkout's own summary.
        const { data: rateRows, error: ratesError } = await admin
          .from('exchange_rates')
          .select('currency, rate_to_php')
        if (ratesError) throw ratesError
        const exchangeRates: ExchangeRates = Object.fromEntries(
          rateRows.map((r) => [r.currency, r.rate_to_php]),
        )

        const steps: {
          automationId: string
          name: string
          scanned: number
          sent: number
          skipped: number
          failures: { cartId: string; error: string }[]
        }[] = []

        // Each step (e.g. 30 min / 8h / 24h / 48h) is evaluated
        // independently against every eligible cart, oldest-threshold
        // first — a cart can and should receive every step in sequence as
        // it ages, not just the first one that matches.
        for (const automation of automations) {
          const inactivityThresholdMs = automation.delay_hours * 60 * 60 * 1000
          const cutoffMs = Date.now() - inactivityThresholdMs
          const cutoffISO = new Date(cutoffMs).toISOString()

          // Coarse filter: any cart that COULD qualify. created_at <= cutoff
          // is a valid lower-bound proxy — no cart_items row can predate its
          // parent cart, so a cart created after the cutoff cannot possibly
          // have been inactive long enough yet, regardless of item activity.
          //
          // Already-sent carts for THIS step are excluded in the query
          // itself (NOT EXISTS against cart_abandonment_sends, see
          // get_eligible_abandoned_carts in 0117_fix_abandoned_cart_scan_window.sql)
          // rather than fetched-then-filtered in JS — carts never leave
          // 'active' except at checkout, so an oldest-first scan that only
          // filtered already-sent carts out afterward would permanently fill
          // its limit with carts that already received every applicable
          // send and never advance to anything new (this is exactly what
          // happened from 2026-09-20 to present: zero sends for 5 weeks
          // because the oldest 500 active+email carts had already been
          // fully processed). Checked per-automation (not a single
          // cart-wide flag), so an earlier step already having sent never
          // blocks a later one.
          //
          // p_max_age_days caps how old a cart can be and still qualify —
          // see 0118_abandoned_cart_backlog_freshness_window.sql: without
          // it, the fix above would immediately drain the ~18k-cart backlog
          // that piled up while this was broken, sending "you left this in
          // your cart" for carts over a month old with a freshly-minted
          // discount code attached. 7 days is a deliberate product choice,
          // not a technical constraint — raise it if stale reminders are
          // ever wanted again.
          const { data: carts, error: cartsError } = await admin.rpc(
            'get_eligible_abandoned_carts',
            {
              p_automation_id: automation.id,
              p_cutoff: cutoffISO,
              p_limit: 500,
              p_max_age_days: 7,
            },
          )
          if (cartsError) throw cartsError

          let sent = 0
          let skipped = 0
          const failures: { cartId: string; error: string }[] = []

          for (const cart of carts) {
            if (!cart.email || unsubscribed.has(cart.email)) {
              skipped += 1
              continue
            }

            try {
              const { data: items, error: itemsError } = await admin
                .from('cart_items')
                .select(
                  'variant_id, quantity, price_cents_snapshot, updated_at',
                )
                .eq('cart_id', cart.id)
              if (itemsError) throw itemsError

              if (items.length === 0) {
                // Nothing to remind them of yet — they may add items later
                // and become a real candidate for this same step.
                skipped += 1
                continue
              }

              // carts.updated_at alone doesn't reflect item changes
              // (cart_items has its own separate updated_at trigger that
              // never propagates to the parent cart), so real "last
              // activity" needs both.
              const lastActivityMs = Math.max(
                new Date(cart.updated_at).getTime(),
                ...items.map((i) => new Date(i.updated_at).getTime()),
              )
              if (lastActivityMs > cutoffMs) {
                // The coarse filter only guaranteed the cart is old enough
                // to have been created before the cutoff, not that it's
                // been quiet since — an item added recently means it's not
                // actually abandoned yet (for this step's threshold).
                skipped += 1
                continue
              }

              const variantIds = Array.from(
                new Set(items.map((i) => i.variant_id)),
              )
              const { data: variants, error: variantsError } = await admin
                .from('product_variants')
                .select(
                  'id, size, color, style, product:products(name, images)',
                )
                .in('id', variantIds)
              if (variantsError) throw variantsError

              // Falls back to PHP (rather than mislabeling a
              // still-in-PHP-cents amount with e.g. an SGD symbol) if no
              // rate happens to be loaded for this cart's currency — same
              // never-lie-about-the-amount fallback the storefront itself
              // uses (CurrencyContext.tsx, checkout/index.tsx).
              const cartCurrency = effectiveCurrency(
                cart.currency,
                exchangeRates,
              )
              const variantsById = new Map(variants.map((v) => [v.id, v]))
              const lineItems = items.map((item) => {
                const v = variantsById.get(item.variant_id)
                const variantLabel = v
                  ? [v.size, v.color, v.style].filter(Boolean).join(' / ') ||
                    null
                  : null
                return {
                  name: v?.product.name ?? 'Item',
                  variantLabel,
                  image: v?.product.images[0] ?? null,
                  quantity: item.quantity,
                  lineTotalCents: convertCents(
                    item.quantity * item.price_cents_snapshot,
                    cartCurrency,
                    exchangeRates,
                  ),
                }
              })

              // Reused across every step of the sequence rather than
              // regenerated per send — a fresh token here would silently
              // invalidate an earlier step's resume/unsubscribe link still
              // sitting in the customer's inbox.
              const recoveryToken = cart.recovery_token ?? generateToken()
              const unsubscribeToken = cart.unsubscribe_token ?? generateToken()

              // Reused across every later step of the sequence that also
              // has a discount configured — a 24h and 48h email are the
              // same "flow" from the customer's perspective, so they get
              // shown the same code, not a fresh one each time (which
              // would also silently orphan whichever code is already
              // sitting in an earlier email in their inbox). Only the
              // first step to mint one sets carts.abandoned_cart_discount_id;
              // every step after that just reads it back. Expires 3 days
              // after that first mint (mintPerRecipientDiscount's
              // expiresInDays) — abandoned-cart is the one automation this
              // applies to; the others never expire their codes.
              let discount: MintedDiscount | null = null
              if (automation.discount_id) {
                if (cart.abandoned_cart_discount_id) {
                  const { data: existing, error: existingError } = await admin
                    .from('discounts')
                    .select(
                      'id, code, type, value, ends_at, max_discount_cents',
                    )
                    .eq('id', cart.abandoned_cart_discount_id)
                    .maybeSingle()
                  if (existingError) throw existingError
                  discount =
                    existing && existing.code
                      ? {
                          ...existing,
                          code: existing.code,
                          endsAt: existing.ends_at,
                          maxDiscountCents: existing.max_discount_cents,
                        }
                      : null
                }
                if (!discount) {
                  discount = await mintPerRecipientDiscount(
                    admin,
                    automation.discount_id,
                    automation.id,
                    { expiresInDays: 3 },
                  )
                  if (discount) {
                    const { error: cartDiscountError } = await admin
                      .from('carts')
                      .update({ abandoned_cart_discount_id: discount.id })
                      .eq('id', cart.id)
                    if (cartDiscountError) throw cartDiscountError
                  }
                }
              }

              await sendEmail({
                to: cart.email,
                subject: automation.subject,
                from: withDisplayName(
                  'Spades Official Abandoned Cart',
                  process.env.RESEND_FROM_EMAIL_ABANDONED_CART,
                ),
                html: renderEmailBlocks(automation.blocks, {
                  itemsHtml: renderItemsTable(lineItems, cartCurrency),
                  placeholders: {
                    resumeUrl: `${siteUrl}/cart/resume/${recoveryToken}`,
                  },
                  discount,
                  unsubscribeUrl: `${siteUrl}/unsubscribe/${unsubscribeToken}`,
                }),
              })

              // Only persist tokens / record the send once the email has
              // actually gone out — if sendEmail throws above, this cart is
              // untouched and gets a fresh attempt on the next run instead.
              if (!cart.recovery_token || !cart.unsubscribe_token) {
                const { error: updateError } = await admin
                  .from('carts')
                  .update({
                    recovery_token: recoveryToken,
                    unsubscribe_token: unsubscribeToken,
                  })
                  .eq('id', cart.id)
                if (updateError) throw updateError
              }

              const { error: sendLogError } = await admin
                .from('cart_abandonment_sends')
                .insert({
                  cart_id: cart.id,
                  email_automation_id: automation.id,
                })
              if (sendLogError) throw sendLogError

              await logEmailSend(
                admin,
                automation.id,
                cart.email,
                discount?.id ?? null,
              )

              sent += 1
            } catch (err) {
              failures.push({
                cartId: cart.id,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }

          steps.push({
            automationId: automation.id,
            name: automation.name,
            scanned: carts.length,
            sent,
            skipped,
            failures,
          })
        }

        return Response.json({ steps })
      },
    },
  },
})
