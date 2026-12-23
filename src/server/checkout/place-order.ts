import { chargedItemAmounts } from '#/lib/creators/money'
/**
 * Places an order from the current guest cart. Follows the plan in
 * README.md: recompute everything server-side, reserve stock atomically per
 * line (rolling back on any failure), then create the order/items/payment
 * rows.
 *
 * Two payment paths:
 *   - 'cod': a real order is placed immediately, payment is collected on
 *     delivery. Stock stays reserved (not committed) until fulfillment.
 *   - 'online': NO order is created here. Stock is reserved the same way,
 *     but the checkout snapshot (customer, pricing, address, item lines) is
 *     held in a `checkout_reservations` row instead of `orders` — no order
 *     number, no order row, no "new order" email — while a payment-provider
 *     order/invoice is created and its URL returned so the caller can
 *     redirect the customer to pay. Which provider depends on the checkout
 *     country: Philippine addresses go through Xendit (GCash/Maya/cards/
 *     bank transfer), everyone else through PayPal — Xendit's account here
 *     only has PHP enabled, while PayPal genuinely settles in the
 *     customer's real currency (see lib/paypal/client.ts). Only once
 *     payment is confirmed — Xendit's webhook, or PayPal's capture-on-
 *     return — does server/checkout/mint-order.ts mint the real order
 *     (order number included), commit stock, and send both emails. If the
 *     customer abandons or fails payment, the reservation row is just
 *     deleted and stock released — nothing about the attempt ever touches
 *     `orders`.
 */
import { buildDiscountBreakdown } from '#/lib/discounts/breakdown'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeader, getRequestUrl } from '@tanstack/react-start/server'
import { placeOrderSchema } from '#/lib/validation/checkout'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { getCartToken } from '#/lib/cart/cart-cookie'
import {
  getActiveVariantStock,
  loadCartWithItems,
} from '#/server/cart/internal'
import {
  assertDiscountIsRedeemable,
  isLineOnSale,
} from '#/server/cart/discount'
import { getCreatorRefFromCookie } from '#/server/analytics/creator-ref.server'
import {
  getActiveGiftDiscount,
  giftVariantIfAllowed,
  listGiftChoices,
} from '#/server/cart/free-gift'
import type { GiftVariant } from '#/server/cart/free-gift'
import { shippingCostCents } from '#/lib/checkout/shipping'
import { applyMarketMarkup } from '#/lib/checkout/market-pricing'
import {
  LALAMOVE_FEE_BUFFER_CENTS,
  LALAMOVE_PAUSE_REASON,
  isLalamoveEligible,
  isLalamovePaused,
} from '#/lib/checkout/lalamove-eligibility'
import { getLalamoveQuotation } from '#/lib/lalamove/client'
import { convertCents, minorUnitsPerMajor } from '#/lib/utils/money'
import type { ExchangeRates } from '#/lib/utils/money'
import type { MarketShippingConfig } from '#/server/storefront/market-pricing'
import type {
  CheckoutReservationItem,
  LalamoveInfo,
} from '#/types/database.types'
import { createXenditHostedPayment } from '#/lib/xendit/client'
import { createPayPalOrder } from '#/lib/paypal/client'
import { getStorefrontScope } from '#/server/storefront/domain'
import {
  inboundReplyToAddress,
  sendEmail,
  withDisplayName,
} from '#/lib/email/resend'
import {
  newOrderEmailHtml,
  newOrderEmailSubject,
} from '#/lib/email/templates/new-order'
import {
  orderConfirmationEmailHtml,
  orderConfirmationEmailSubject,
} from '#/lib/email/templates/order-confirmation'

import { CART_ERROR_MESSAGES } from '#/lib/checkout/cart-errors'
import {
  GIFT_CARD_ERROR_MESSAGES,
  splitGiftCardPayment,
} from '#/lib/gift-cards/gift-card'

export const placeOrder = createServerFn({ method: 'POST' })
  .validator(placeOrderSchema)
  .handler(
    async ({
      data,
    }): Promise<{
      orderId: string | null
      orderNumber: string | null
      reservationId: string | null
      invoiceUrl: string | null
    }> => {
      const admin = getSupabaseAdminClient()
      const scope = await getStorefrontScope()
      const token = getCartToken()
      if (!token) throw new Error(CART_ERROR_MESSAGES.no_cart_token)
      // Card-sizes A/B group for this order (null outside the test). Online
      // payments carry it on the reservation; a DB trigger copies it onto
      // the order when mint_checkout_order creates it (migration 0151).
      const { resolveRecordedCardSizesVariant } =
        await import('#/server/storefront/experiments')
      const abCardSizes = await resolveRecordedCardSizesVariant(
        getRequestHeader('cookie'),
      )

      // Looked up regardless of status (not just 'active') so a cart that
      // already became an order gets its own clear message instead of a
      // misleading "Your cart is empty" — see lib/checkout/cart-errors.ts.
      const { data: cartRow, error: cartLookupError } = await admin
        .from('carts')
        .select('id, status')
        .eq('session_token', token)
        .maybeSingle()
      if (cartLookupError) throw cartLookupError
      if (!cartRow) throw new Error(CART_ERROR_MESSAGES.no_cart_token)
      if (cartRow.status === 'converted') {
        throw new Error(CART_ERROR_MESSAGES.cart_already_ordered)
      }
      if (cartRow.status !== 'active') {
        throw new Error(CART_ERROR_MESSAGES.cart_not_active)
      }

      const cart = await loadCartWithItems(admin, cartRow.id)
      if (cart.items.length === 0) {
        throw new Error(CART_ERROR_MESSAGES.cart_no_items)
      }
      // Never charge a total the shopper didn't see: if this load just
      // dropped a lapsed code, stop so the page can show the new total.
      if (cart.removedDiscountCode) {
        throw new Error(CART_ERROR_MESSAGES.discount_removed)
      }

      // Re-verify stock right now — the cart's snapshot may be stale. Checked
      // in parallel rather than one round-trip per line — with a multi-item
      // cart, doing this sequentially was adding real, avoidable latency to
      // every checkout. is_pre_order (see 0086_pre_orders.sql) is an
      // explicit staff choice and wins outright regardless of real stock —
      // a pre-order line is checked against pre-order availability only,
      // never blended with availableStock.
      const stockChecks = await Promise.all(
        cart.items.map((item) => getActiveVariantStock(admin, item.variant_id)),
      )
      cart.items.forEach((item, i) => {
        const stock = stockChecks[i]
        const sellingAsPreOrder = Boolean(stock?.isPreOrder)
        const availableForThisLine = !stock
          ? 0
          : sellingAsPreOrder
            ? stock.preOrderAvailable
            : stock.availableStock
        if (availableForThisLine < item.quantity) {
          throw new Error(
            `"${item.variant.product.name}" no longer has enough stock`,
          )
        }
      })
      const preOrderVariantIds = new Set(
        cart.items
          .filter((_item, i) => Boolean(stockChecks[i]?.isPreOrder))
          .map((item) => item.variant_id),
      )
      const hasPreOrderItems = preOrderVariantIds.size > 0

      // Free gift deal: re-validate the customer's pick right now (still
      // qualifying, still a gift item, still in stock). If the cart
      // qualifies but nothing valid is picked while there are items to
      // pick from, stop so the customer can choose instead of silently
      // losing their free item.
      let giftVariant: GiftVariant | null = null
      if (cart.freeGift && cart.freeGift.itemsNeeded === 0) {
        const gift = await getActiveGiftDiscount(
          admin,
          cart.freeGift.discountId,
        )
        if (gift) {
          if (cart.freeGift.pick) {
            giftVariant = await giftVariantIfAllowed(
              admin,
              gift,
              cart.freeGift.pick.variantId,
              scope.brand,
            )
          }
          if (!giftVariant) {
            const choices = await listGiftChoices(admin, gift, scope.brand)
            if (choices.length > 0) {
              throw new Error(CART_ERROR_MESSAGES.choose_free_gift)
            }
          }
        }
      }

      const isLalamove = data.contact.shippingMethod === 'lalamove'
      // COD rules, checked once totals are known (below) — a gift card that
      // covers the whole order means nothing is collected on delivery, so
      // none of these apply then.
      async function assertCodAllowed() {
        // Never trust the client's payment method choice alone — a stale page
        // (or a hand-crafted request) could still submit 'cod' after a staff
        // member restricted it for something in this cart.
        if (data.paymentProvider === 'cod' && !cart.codAvailable) {
          throw new Error(
            'Cash on Delivery is not available for items in your cart. Please pay online instead.',
          )
        }

        // COD defaults to Philippines-only (see payment.tsx), but a market's
        // "Allow Cash on Delivery" toggle (admin/markets) can opt its
        // countries in too — never trust the client's payment method alone,
        // same principle as every other check in this block. Message
        // deliberately doesn't name the Philippines — this is a customer-
        // facing string on an international checkout, not a place to
        // reference a country that isn't theirs.
        if (data.paymentProvider === 'cod' && data.contact.country !== 'PH') {
          const { data: codMarket } = await admin
            .from('markets')
            .select('market_countries!inner(country_code)')
            .eq('is_active', true)
            .eq('cod_enabled', true)
            .eq('market_countries.country_code', data.contact.country)
            .maybeSingle()
          if (!codMarket) {
            throw new Error(
              'Cash on Delivery is not available. Please pay online instead.',
            )
          }
        }

        // Staff-maintained list of cities/municipalities with a history of
        // high return/failed-delivery rates from couriers — same
        // never-trust-the-client principle as the checks above. Not an
        // absolute block: a customer with a proven delivery track record
        // (see cod-trust.ts) is still allowed COD even here.
        if (data.paymentProvider === 'cod' && data.contact.country === 'PH') {
          const { resolveCodCityEligibility } =
            await import('#/server/checkout/cod-city-restriction')
          const cityEligibility = await resolveCodCityEligibility(admin, {
            email: data.contact.email,
            region: data.contact.region ?? '',
            province: data.contact.province,
            city: data.contact.city,
          })
          if (cityEligibility.restricted) {
            throw new Error(
              cityEligibility.reason ??
                'Cash on Delivery is not available in your area. Please pay online instead.',
            )
          }
        }

        // Lalamove is Spades/Metro-Manila-only, unavailable Saturday from 3PM
        // onwards or on Sundays, and online-payment-only — same
        // never-trust-the-client principle as the COD check above.
        if (isLalamove && data.paymentProvider === 'cod') {
          throw new Error('Lalamove delivery requires online payment.')
        }
      }
      // Lalamove is a same-day courier pickup — there's no real stock to
      // hand a rider until the pre-order arrives (see receivePreOrderStock),
      // same reasoning as pre-order never mixing with regular in-stock
      // items in one order.
      if (isLalamove && hasPreOrderItems) {
        throw new Error(
          'Lalamove delivery is not available for pre-order items, since there is no stock yet to hand a rider. Please choose a different delivery method.',
        )
      }
      if (isLalamove && isLalamovePaused()) {
        throw new Error(LALAMOVE_PAUSE_REASON)
      }
      if (
        isLalamove &&
        !isLalamoveEligible({
          brand: scope.brand,
          region: data.contact.region ?? '',
        })
      ) {
        throw new Error(
          'Lalamove delivery is only available for Metro Manila addresses on the Spades store, and not Saturday from 3PM onwards or on Sundays.',
        )
      }

      // Re-validate the applied discount's usage/date window one more time
      // — it may have expired or hit its cap since it was applied.
      let discountRow: {
        id: string
        times_used: number
      } | null = null
      if (cart.discount) {
        const { data: freshDiscount, error: discountError } = await admin
          .from('discounts')
          .select('*')
          .eq('id', cart.discount.id)
          .single()
        if (discountError) throw discountError
        assertDiscountIsRedeemable(freshDiscount)
        discountRow = freshDiscount
      }

      const rawSubtotalCents = cart.items.reduce(
        (sum, item) => sum + item.quantity * item.price_cents_snapshot,
        0,
      )
      const discountCents = cart.discount?.amountCents ?? 0

      // Needed both for the flat USD international shipping fallback and
      // for converting a market's own shipping_currency (e.g. SGD) to PHP
      // cents below — re-fetched server-side rather than trusting anything
      // the client computed, same principle as the currency-charging rate
      // lookup further below.
      let exchangeRates: ExchangeRates = {}
      if (data.contact.country !== 'PH') {
        const { data: rateRows } = await admin
          .from('exchange_rates')
          .select('currency, rate_to_php')
        exchangeRates = Object.fromEntries(
          (rateRows ?? []).map((r) => [r.currency, r.rate_to_php]),
        )
      }

      // Per-country product markup (see lib/checkout/market-pricing.ts) —
      // keyed by shipping destination, never by the customer's display
      // currency, and never applied to the shipping fee below. Re-fetched
      // server-side rather than trusting anything the client computed, same
      // principle as the exchange-rate lookup above. `subtotalCents` from
      // here on is the marked-up figure — order_items keep their original
      // (unmarked) per-line snapshot pricing, so `market_markup_percent` is
      // what reconciles orders.subtotal_cents against the item lines for a
      // marked-up international order.
      let marketMarkupPercent: number | undefined
      let marketShipping: MarketShippingConfig | undefined
      if (data.contact.country !== 'PH') {
        const { data: marketRow } = await admin
          .from('markets')
          .select(
            'markup_percent, shipping_price_cents, shipping_currency, free_shipping_min_subtotal_cents, free_shipping_min_items, market_countries!inner(country_code)',
          )
          .eq('is_active', true)
          .eq('market_countries.country_code', data.contact.country)
          .maybeSingle()
        marketMarkupPercent = marketRow?.markup_percent
        if (marketRow) {
          marketShipping = {
            shippingPriceCents: marketRow.shipping_price_cents,
            shippingCurrency: marketRow.shipping_currency,
            freeShippingMinSubtotalCents:
              marketRow.free_shipping_min_subtotal_cents,
            freeShippingMinItems: marketRow.free_shipping_min_items,
          }
        }
      }
      const subtotalCents = applyMarketMarkup(
        rawSubtotalCents,
        marketMarkupPercent,
      )
      // discountCents above is computed cart-side against the raw
      // (pre-markup) subtotal — the cart has no notion of checkout country.
      // Scaling it by the same markup here keeps a percentage-off code
      // meaning what it says against what the customer is actually charged,
      // instead of only discounting the pre-markup amount and leaving the
      // rest of the markup un-discounted. Everything from here on
      // (shipping's free-threshold check, totalCents, and the stored
      // order/reservation discount_cents) uses this charged figure, kept
      // consistent with subtotal_cents already being the marked-up amount.
      const chargedDiscountCents = applyMarketMarkup(
        discountCents,
        marketMarkupPercent,
      )
      // What each discount took off (sale, bundle deal, code), saved on
      // the order for admin — same lines the customer saw at checkout.
      const discountBreakdown = buildDiscountBreakdown(
        cart.discount,
        chargedDiscountCents,
      )

      const itemCount = cart.items.reduce((sum, item) => sum + item.quantity, 0)
      let shippingCents = shippingCostCents(
        data.contact.country,
        data.contact.region ?? '',
        data.contact.province,
        subtotalCents - chargedDiscountCents,
        itemCount,
        exchangeRates,
        marketShipping,
        cart.discount?.excludesFreeShipping ?? false,
      )

      let lalamoveInfo: LalamoveInfo | null = null
      if (isLalamove) {
        const dropoffLat = data.contact.lalamoveDropoffLat
        const dropoffLng = data.contact.lalamoveDropoffLng
        const dropoffAddress = data.contact.lalamoveDropoffAddress
        if (dropoffLat == null || dropoffLng == null || !dropoffAddress) {
          throw new Error('Missing Lalamove delivery pin.')
        }
        // Never trust the client's earlier estimate — a Lalamove quotation
        // is only valid 5 minutes, and checkout may well have taken longer.
        const quotation = await getLalamoveQuotation({
          dropoffLat,
          dropoffLng,
          dropoffAddress,
        })
        lalamoveInfo = {
          quotationId: quotation.quotationId,
          pickupStopId: quotation.pickupStopId,
          dropoffStopId: quotation.dropoffStopId,
          dropoffLat,
          dropoffLng,
          dropoffAddress,
          estimatedFeeCents: quotation.feeCents,
          quotedAt: new Date().toISOString(),
        }
        // Charged same as any other shipping method — the live quote plus
        // a fixed buffer, since the actual trip gets re-quoted (and may
        // differ slightly) when staff book it later. The buffer is the
        // store's cushion against that drift; the customer is never asked
        // for anything more once they've paid this.
        shippingCents = quotation.feeCents + LALAMOVE_FEE_BUFFER_CENTS
      }

      const totalCents = Math.max(
        0,
        subtotalCents - chargedDiscountCents + shippingCents,
      )

      // Gift card (0149): looked up now, actually taken off the card only
      // once stock is reserved (holdGiftCard below). Philippine deliveries
      // only — cards are in pesos and COD / Xendit are PH-only.
      const giftCards = data.giftCardCode
        ? await import('#/server/gift-cards/internal')
        : null
      let giftCard: Awaited<
        ReturnType<NonNullable<typeof giftCards>['findUsableGiftCard']>
      > | null = null
      let giftSplit: ReturnType<typeof splitGiftCardPayment> | null = null
      if (giftCards && data.giftCardCode) {
        if (data.contact.country !== 'PH') {
          throw new Error(GIFT_CARD_ERROR_MESSAGES.gift_card_ph_only)
        }
        giftCard = await giftCards.findUsableGiftCard(admin, data.giftCardCode)
        giftSplit = splitGiftCardPayment(totalCents, giftCard.balanceCents)
        if (giftSplit.appliedCents <= 0) giftSplit = null
      }
      const giftCardCents = giftSplit?.appliedCents ?? 0
      // What's left to pay by COD or online after the gift card.
      const amountDueCents = totalCents - giftCardCents
      const payMode: 'cod' | 'online' | 'gift_card' = giftSplit?.coversTotal
        ? 'gift_card'
        : data.paymentProvider
      if (payMode === 'cod') await assertCodAllowed()

      const email = data.contact.email.trim().toLowerCase()
      // customers_email_key enforces uniqueness on lower(email), not the raw
      // column — a plain .eq() misses an existing customer whose email
      // happens to be stored with different casing (e.g. from an older
      // order, or a marketplace-synced customer), which would otherwise
      // send this down the insert branch below straight into that
      // case-insensitive unique constraint and fail the whole checkout for
      // a real, paying customer. ilike (with % / _ escaped, so this stays
      // an exact match) mirrors lower(email)'s actual semantics — see
      // sync-engine.ts's identical fix for the same bug on the marketplace
      // order-import side.
      const { data: existingCustomer, error: customerLookupError } = await admin
        .from('customers')
        .select('id')
        .ilike('email', email.replace(/[%_]/g, '\\$&'))
        .maybeSingle()
      if (customerLookupError) throw customerLookupError

      let customerId: string
      if (existingCustomer) {
        customerId = existingCustomer.id
        await admin
          .from('customers')
          .update({
            phone: data.contact.phone,
            full_name: data.contact.recipientName,
          })
          .eq('id', customerId)
      } else {
        const { data: newCustomer, error: createCustomerError } = await admin
          .from('customers')
          .insert({
            email,
            phone: data.contact.phone,
            full_name: data.contact.recipientName,
            is_guest: true,
          })
          .select('id')
          .single()
        if (createCustomerError) throw createCustomerError
        customerId = newCustomer.id
      }

      // Reserve stock for every line atomically; unwind on any failure. A
      // pre-order line reserves against pre_order_quantity/pre_order_reserved
      // instead (reserve_pre_order_stock) — there's no real inventory to
      // touch until receivePreOrderStock later migrates this reservation
      // onto the real ('main') location once stock actually arrives.
      const reserved: {
        variantId: string
        quantity: number
        isPreOrder: boolean
      }[] = []
      async function releaseAllReserved() {
        for (const r of reserved) {
          await admin.rpc(
            r.isPreOrder ? 'release_pre_order_stock' : 'release_variant_stock',
            { p_variant_id: r.variantId, p_quantity: r.quantity },
          )
        }
      }

      // Reserved concurrently, not one row at a time — each RPC call locks
      // only its own variant's row, so there's no cross-item contention to
      // avoid by going sequentially, and a multi-item cart was paying a full
      // network round-trip per line for no benefit.
      const reserveResults = await Promise.all(
        cart.items.map(async (item) => {
          const isPreOrder = preOrderVariantIds.has(item.variant_id)
          const { data: ok, error } = await admin.rpc(
            isPreOrder ? 'reserve_pre_order_stock' : 'reserve_variant_stock',
            { p_variant_id: item.variant_id, p_quantity: item.quantity },
          )
          return { item, ok, error, isPreOrder }
        }),
      )

      for (const r of reserveResults) {
        if (!r.error && r.ok) {
          reserved.push({
            variantId: r.item.variant_id,
            quantity: r.item.quantity,
            isPreOrder: r.isPreOrder,
          })
        }
      }

      const failed = reserveResults.find((r) => r.error || !r.ok)
      if (failed) {
        await releaseAllReserved()
        if (failed.error) throw failed.error
        throw new Error(`"${failed.item.variant.product.name}" just sold out`)
      }

      // The free item is reserved like any other line, so it can't be
      // promised to two orders at once.
      if (giftVariant) {
        const { data: ok, error } = await admin.rpc('reserve_variant_stock', {
          p_variant_id: giftVariant.variantId,
          p_quantity: 1,
        })
        if (error || !ok) {
          await releaseAllReserved()
          if (error) throw error
          throw new Error(CART_ERROR_MESSAGES.free_gift_sold_out)
        }
        reserved.push({
          variantId: giftVariant.variantId,
          quantity: 1,
          isPreOrder: false,
        })
      }

      const shippingAddress = {
        email,
        recipientName: data.contact.recipientName,
        phone: data.contact.phone,
        country: data.contact.country,
        region: data.contact.region ?? null,
        province: data.contact.province,
        city: data.contact.city,
        barangay: data.contact.barangay ?? null,
        postalCode: data.contact.postalCode || null,
        addressLine1: data.contact.addressLine1,
        addressLine2: data.contact.addressLine2 ?? null,
        landmark: data.contact.landmark ?? null,
      }

      // A duplicated product's variants start with a blank SKU (see
      // duplicateProduct) until staff fill one in, and the activation guard
      // in updateProduct is what's supposed to keep a blank-SKU variant
      // from ever going active/sellable — this is the last line of
      // defense against that invariant somehow not holding, since
      // order_items.sku_snapshot is NOT NULL and would otherwise fail the
      // whole checkout with a raw DB error instead of a clear one.
      const missingSku = cart.items.find((item) => !item.variant.sku)
      if (missingSku) {
        throw new Error(
          `"${missingSku.variant.product.name}" isn't available for purchase yet — please remove it from your cart.`,
        )
      }

      const chargedAmounts = chargedItemAmounts(
        subtotalCents,
        chargedDiscountCents,
        cart.items.map((item) => ({
          subtotal: item.quantity * item.price_cents_snapshot,
          discount:
            cart.discount?.itemBreakdown.find(
              (entry) => entry.cartItemId === item.id,
            )?.discountedAmountCents ?? 0,
        })),
      )
      const affiliate = cart.discount?.affiliate ?? null
      // Creator tracking link (?ref=, migration 0138): no creator code at
      // checkout but a valid ref cookie → the order is attributed to that
      // creator as a 'link' order, at the same rates as their code
      // (discounted/sale lines earn the sale rate). The code itself is
      // never applied here — the shopper pays exactly what they saw.
      const linkRef = affiliate
        ? null
        : await getCreatorRefFromCookie(admin, scope.brand).catch(() => null)
      const lineDiscountCents = (itemId: string) =>
        cart.discount?.itemBreakdown.find((e) => e.cartItemId === itemId)
          ?.discountedAmountCents ?? 0
      const itemsPayload: CheckoutReservationItem[] = cart.items.map(
        (item, index) => {
          const lineSubtotalCents = item.quantity * item.price_cents_snapshot
          const variantLabel = [
            item.variant.size,
            item.variant.color,
            item.variant.style,
          ]
            .filter(Boolean)
            .join(' / ')

          return {
            variantId: item.variant_id,
            productNameSnapshot: item.variant.product.name,
            variantLabelSnapshot: variantLabel || null,
            skuSnapshot: item.variant.sku!,
            unitPriceCents: item.price_cents_snapshot,
            quantity: item.quantity,
            lineSubtotalCents,
            lineDiscountCents: 0,
            lineTotalCents: lineSubtotalCents,
            ...chargedAmounts[index],
            unitCostCentsSnapshot: item.variant.cost_cents,
            // Affiliate sale mode: the rate this line's commission is
            // earned at, fixed now so later rate edits don't touch it.
            creatorCommissionBps: affiliate
              ? affiliate.saleItemIds.includes(item.id)
                ? affiliate.saleCommissionBps
                : affiliate.normalCommissionBps
              : linkRef
                ? isLineOnSale(item, lineDiscountCents(item.id))
                  ? linkRef.saleCommissionBps
                  : linkRef.commissionBps
                : null,
            isPreOrder: preOrderVariantIds.has(item.variant_id),
          }
        },
      )

      if (giftVariant) {
        itemsPayload.push({
          variantId: giftVariant.variantId,
          productNameSnapshot: `${giftVariant.productName} (Free gift)`,
          variantLabelSnapshot: giftVariant.variantLabel,
          skuSnapshot: giftVariant.sku,
          unitPriceCents: 0,
          quantity: 1,
          lineSubtotalCents: 0,
          lineDiscountCents: 0,
          lineTotalCents: 0,
          chargedProductCents: 0,
          chargedDiscountCents: 0,
          unitCostCentsSnapshot: giftVariant.costCents,
          isPreOrder: false,
        })
      }

      // Take the gift card part off the card now, under a row lock — two
      // checkouts can't both spend it. Given back on any failure below.
      let giftHold: { redemptionId: string } | null = null
      if (giftCards && giftCard && giftSplit) {
        try {
          giftHold = await giftCards.holdGiftCard(
            admin,
            giftCard.code,
            giftSplit.appliedCents,
            giftSplit.coversTotal,
          )
        } catch (err) {
          await releaseAllReserved()
          throw err
        }
      }
      async function unwindAll() {
        await releaseAllReserved()
        if (giftCards && giftHold) {
          await giftCards.releaseGiftCardHold(admin, giftHold.redemptionId)
        }
      }

      const origin = getRequestUrl().origin
      const emailItems: {
        name: string
        variantLabel: string | null
        quantity: number
        imageUrl: string | null
        lineTotalCents: number
      }[] = cart.items.map((item) => ({
        name: item.variant.product.name,
        variantLabel:
          [item.variant.size, item.variant.color, item.variant.style]
            .filter(Boolean)
            .join(' / ') || null,
        quantity: item.quantity,
        imageUrl: item.variant.product.images[0] ?? null,
        lineTotalCents: item.quantity * item.price_cents_snapshot,
      }))
      if (giftVariant) {
        emailItems.push({
          name: `${giftVariant.productName} (Free gift)`,
          variantLabel: giftVariant.variantLabel,
          quantity: 1,
          imageUrl: giftVariant.imageUrl,
          lineTotalCents: 0,
        })
      }

      // ---- COD, or fully paid by gift card: a real, confirmed order the
      // moment it's placed ----
      if (payMode === 'cod' || payMode === 'gift_card') {
        const isCod = payMode === 'cod'
        const { data: order, error: orderError } = await admin
          .from('orders')
          .insert({
            customer_id: customerId,
            status: isCod ? 'pending_payment' : 'paid',
            source: 'storefront',
            subtotal_cents: subtotalCents,
            discount_cents: chargedDiscountCents,
            shipping_cents: shippingCents,
            total_cents: totalCents,
            gift_card_cents: giftCardCents,
            discount_id: cart.discount?.id ?? null,
            discount_breakdown: discountBreakdown,
            shipping_address: shippingAddress,
            is_cod: isCod,
            currency: data.currency,
            brand: scope.brand,
            market_markup_percent: marketMarkupPercent ?? null,
            customer_notes: data.contact.orderNotes || null,
            has_pre_order_items: hasPreOrderItems,
            fbclid: data.fbclid || null,
            creator_ref_code: linkRef?.code ?? null,
            ab_card_sizes: abCardSizes,
          })
          .select('id, order_number')
          .single()
        if (orderError) {
          await unwindAll()
          throw orderError
        }

        const orderItemsPayload = itemsPayload.map((item) => ({
          order_id: order.id,
          variant_id: item.variantId,
          product_name_snapshot: item.productNameSnapshot,
          variant_label_snapshot: item.variantLabelSnapshot,
          sku_snapshot: item.skuSnapshot,
          unit_price_cents: item.unitPriceCents,
          quantity: item.quantity,
          line_subtotal_cents: item.lineSubtotalCents,
          line_discount_cents: item.lineDiscountCents,
          line_total_cents: item.lineTotalCents,
          charged_product_cents: item.chargedProductCents,
          charged_discount_cents: item.chargedDiscountCents,
          unit_cost_cents_snapshot: item.unitCostCentsSnapshot,
          creator_commission_bps: item.creatorCommissionBps ?? null,
          is_pre_order: item.isPreOrder,
        }))
        const { error: itemsError } = await admin
          .from('order_items')
          .insert(orderItemsPayload)
        if (itemsError) {
          await unwindAll()
          throw itemsError
        }

        // The gift card part is its own captured payment; COD collects the
        // rest on delivery.
        if (giftCards && giftHold) {
          await giftCards.captureGiftCardHold(
            admin,
            giftHold.redemptionId,
            order.id,
          )
        }
        if (isCod) {
          const { error: paymentError } = await admin.from('payments').insert({
            order_id: order.id,
            provider: 'cod',
            status: 'pending',
            amount_cents: amountDueCents,
            idempotency_key: crypto.randomUUID(),
          })
          if (paymentError) throw paymentError
        }

        if (discountRow) {
          await admin
            .from('discounts')
            .update({ times_used: discountRow.times_used + 1 })
            .eq('id', discountRow.id)
        }

        await admin
          .from('carts')
          .update({ status: 'converted' })
          .eq('id', cart.id)

        // Best-effort and explicitly NOT awaited for both emails below — a
        // Resend outage should never block the customer's checkout response.
        const storeOwnerEmail = process.env.STORE_OWNER_EMAIL
        if (storeOwnerEmail) {
          void sendEmail({
            to: storeOwnerEmail,
            subject: newOrderEmailSubject(order.order_number),
            from: withDisplayName(
              'Spades Official Orders',
              process.env.RESEND_FROM_EMAIL_ORDERS,
            ),
            html: newOrderEmailHtml({
              orderNumber: order.order_number,
              customerName: data.contact.recipientName,
              customerEmail: email,
              totalCents,
              // COD is a domestic cash arrangement (blocked for non-PH
              // addresses above) — genuinely collected in PHP regardless of
              // the customer's browsing display currency.
              currency: 'PHP',
              isCod,
              giftCardCents,
              items: emailItems,
              orderUrl: `${origin}/admin/orders/${order.id}`,
            }),
          }).catch((err: unknown) => {
            console.error('Failed to send new-order notification email:', err)
          })
        }

        void sendEmail({
          to: email,
          subject: orderConfirmationEmailSubject(order.order_number),
          from: withDisplayName(
            'Spades Official Orders',
            process.env.RESEND_FROM_EMAIL_ORDERS,
          ),
          html: orderConfirmationEmailHtml({
            orderNumber: order.order_number,
            items: emailItems,
            subtotalCents,
            shippingCents,
            discountCents: chargedDiscountCents,
            totalCents,
            giftCardCents,
            currency: 'PHP',
            trackingUrl: `${origin}/track/${order.id}`,
          }),
          replyTo: inboundReplyToAddress(order.id),
        }).catch((err: unknown) => {
          console.error('Failed to send order confirmation email:', err)
        })

        return {
          orderId: order.id,
          orderNumber: order.order_number,
          reservationId: null,
          invoiceUrl: null,
        }
      }

      // ---- Online payment: nothing enters `orders` until Xendit confirms
      // PAID (see api/webhooks/xendit.ts). Until then this is just a
      // reservation holding the stock + snapshot needed to mint the real
      // order later. ----
      const { data: reservation, error: reservationError } = await admin
        .from('checkout_reservations')
        .insert({
          customer_id: customerId,
          cart_id: cart.id,
          brand: scope.brand,
          currency: data.currency,
          subtotal_cents: subtotalCents,
          discount_cents: chargedDiscountCents,
          shipping_cents: shippingCents,
          total_cents: totalCents,
          gift_card_cents: giftCardCents,
          discount_id: cart.discount?.id ?? null,
          discount_breakdown: discountBreakdown,
          market_markup_percent: marketMarkupPercent ?? null,
          shipping_address: shippingAddress,
          items: itemsPayload,
          shipping_method: data.contact.shippingMethod,
          lalamove_info: lalamoveInfo,
          customer_notes: data.contact.orderNotes || null,
          fbclid: data.fbclid || null,
          creator_ref_code: linkRef?.code ?? null,
          ab_card_sizes: abCardSizes,
        })
        .select('id')
        .single()
      if (reservationError) {
        await unwindAll()
        throw reservationError
      }

      let invoiceUrl: string
      try {
        // Payment expiry / cancel releases the gift card part together with
        // the stock (release-reservation.ts); PAID captures it inside
        // mint_checkout_order.
        if (giftCards && giftHold) {
          await giftCards.attachGiftCardHoldToReservation(
            admin,
            giftHold.redemptionId,
            reservation.id,
          )
        }
        if (data.contact.country === 'PH') {
          // Xendit's legacy Invoice API (used here) rejects any currency
          // the merchant hasn't had explicitly enabled on their account —
          // live-tested and confirmed for this account (only PHP is
          // enabled; trying SGD returned "currency SGD is not configured
          // in your settings yet"). So Philippine online payment always
          // actually charges PHP regardless of the customer's selected
          // display currency — browsing/checkout still shows their chosen
          // currency (see CurrencyContext.tsx), this is only about what
          // Xendit itself is told to charge.
          const hosted = await createXenditHostedPayment({
            referenceId: reservation.id,
            // Only what's left after the gift card.
            amount: amountDueCents / 100,
            payerEmail: email,
            description: `${scope.name} order`,
            // cartId/method let confirmation.tsx fire checkout_order_success
            // under the same cart_id the rest of the checkout funnel was
            // tracked with (see lib/analytics/checkout-tracking.ts) —
            // encoded since cart.id is a UUID but still worth not trusting
            // blindly in a URL.
            successUrl: `${origin}/checkout/confirmation?reservation=${reservation.id}&value=${(totalCents / 100).toFixed(2)}&currency=PHP&cartId=${encodeURIComponent(cart.id)}&method=online`,
            failureUrl: `${origin}/checkout?paymentFailed=true`,
            // Abandoned payments shouldn't leave stock reserved
            // indefinitely — Xendit pushes an expiry webhook event at
            // this point, which releases the reservation (xendit.ts).
            // 5 minutes for invoices; Payment Sessions can't go below 10.
            lifetimeSeconds: 300,
          })
          invoiceUrl = hosted.url
          // Holds an invoice id or a Payment Session id ("ps-...").
          await admin
            .from('checkout_reservations')
            .update({ xendit_invoice_id: hosted.id })
            .eq('id', reservation.id)
        } else {
          // Non-Philippines checkouts go through PayPal instead — it
          // genuinely settles in the customer's real currency, unlike
          // Xendit's PHP-only-enabled account. totalCents is always PHP
          // cents up to this point (see subtotal/shipping computation
          // above), converted here to data.currency using the same
          // exchange_rates table (currency per 1 PHP) already fetched for
          // this non-PH checkout. Never fall back to charging PHP
          // silently on a missing rate — that would tell the customer
          // they paid one amount while actually being charged another.
          const rate =
            data.currency === 'PHP' ? 1 : exchangeRates[data.currency]
          if (!rate) {
            throw new Error(
              `Missing exchange rate for ${data.currency} — cannot charge via PayPal.`,
            )
          }
          // Routed through convertCents (not a raw rate multiply) so the
          // amount actually charged matches the clean, rounded price the
          // customer saw on the checkout page exactly — see convertCents'
          // roundToCleanDisplayAmount for why this isn't simply
          // totalCents * rate.
          const decimals = minorUnitsPerMajor(data.currency) === 1 ? 0 : 2
          const chargeAmount = (
            convertCents(amountDueCents, data.currency, exchangeRates) /
            minorUnitsPerMajor(data.currency)
          ).toFixed(decimals)

          const paypalOrder = await createPayPalOrder({
            referenceId: reservation.id,
            amount: chargeAmount,
            currencyCode: data.currency,
            description: `${scope.name} order`,
            returnUrl: `${origin}/checkout/paypal-return?reservation=${reservation.id}`,
            cancelUrl: `${origin}/checkout/paypal-cancel?reservation=${reservation.id}`,
            brandName: scope.name,
          })
          invoiceUrl = paypalOrder.approveUrl
          await admin
            .from('checkout_reservations')
            .update({ paypal_order_id: paypalOrder.id })
            .eq('id', reservation.id)
        }
      } catch (err) {
        await unwindAll()
        await admin
          .from('checkout_reservations')
          .delete()
          .eq('id', reservation.id)
        throw err
      }

      // The cart is spent the moment checkout is attempted, whether or not
      // payment ultimately succeeds — same as the COD path above. If the
      // customer abandons payment and comes back, a fresh cart starts.
      await admin
        .from('carts')
        .update({ status: 'converted' })
        .eq('id', cart.id)

      return {
        orderId: null,
        orderNumber: null,
        reservationId: reservation.id,
        invoiceUrl,
      }
    },
  )
