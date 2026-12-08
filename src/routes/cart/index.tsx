import { useEffect, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useCart } from '#/lib/cart/CartContext'
import { useCurrency } from '#/lib/currency/CurrencyContext'
import { useLanguage } from '#/lib/i18n/LanguageContext'
import { DiscountBreakdown } from '#/components/storefront/DiscountBreakdown'
import { AffiliateSaleNote } from '#/components/storefront/AffiliateSaleNote'
import { getErrorMessage } from '#/lib/utils/errors'
import { FreeShippingNudge } from '#/components/storefront/FreeShippingNudge'
import { CartStockWarning } from '#/components/storefront/CartStockWarning'
import { trackCheckoutEvent } from '#/lib/analytics/checkout-tracking'
import { trackStorefrontEvent } from '#/lib/analytics/storefront-event'
import {
  CartShippingLine,
  FreeShippingBar,
  quoteMetadata,
  useCartShippingQuote,
} from '#/components/storefront/ShippingEstimate'
import {
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
} from '#/components/storefront/ui'
import {
  HaveACodeLink,
  SaleAppliedLine,
  SecureCheckoutLine,
  trackPromoResult,
} from '#/components/storefront/PromoCode'
import { useFeatureFlags } from '#/lib/feature-flags'

export const Route = createFileRoute('/cart/')({
  component: CartPage,
})

function CartPage() {
  const {
    formatPriceWithMarkup: formatPrice,
    freeShippingProgressForBrowsing,
  } = useCurrency()
  const { storefrontScope } = Route.useRouteContext()
  const { t } = useLanguage()
  const {
    cart,
    subtotalCents,
    discountCents,
    totalCents,
    itemCount,
    isLoading,
    updateQuantity,
    removeItem,
    applyDiscountCode,
    removeDiscountCode,
  } = useCart()
  const [error, setError] = useState<string | null>(null)
  const flags = useFeatureFlags()
  const [discountInput, setDiscountInput] = useState('')
  const [discountError, setDiscountError] = useState<string | null>(null)
  const [applyingDiscount, setApplyingDiscount] = useState(false)

  const cartId = cart?.id ?? null
  const hasItems = (cart?.items.length ?? 0) > 0

  // PH shipping estimate — same rates checkout charges (getShippingQuote).
  const {
    quote: shippingQuote,
    region: shippingRegion,
    setRegion: setShippingRegion,
    isPh,
  } = useCartShippingQuote({
    subtotalCents: subtotalCents - discountCents,
    excludeFreeShipping: cart?.discount?.excludesFreeShipping ?? false,
  })
  const shippingShownKey = `${cartId}:${shippingQuote.known ? shippingQuote.zone : 'unknown'}:${shippingQuote.known ? shippingQuote.feeCents : shippingQuote.isFree}`
  useEffect(() => {
    if (!cartId || !hasItems || !isPh) return
    trackStorefrontEvent({
      eventType: 'cart_shipping_shown',
      path: '/cart',
      brand: storefrontScope.brand,
      metadata: {
        ...quoteMetadata(shippingQuote, 'cart_page'),
        subtotal_cents: subtotalCents - discountCents,
      },
      onceKey: shippingShownKey,
    })
  }, [shippingShownKey, hasItems, isPh])
  useEffect(() => {
    if (!cartId || !hasItems) return
    trackCheckoutEvent({
      cartId,
      eventType: 'cart_view',
      brand: storefrontScope.brand,
      metadata: {
        item_count: itemCount,
        subtotal_cents: subtotalCents,
        source: 'cart_page',
      },
    })
    // Once per cart per session (trackCheckoutEvent dedupes) — only needs
    // to run when a cart with items first shows up.
  }, [cartId, hasItems])

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-16 text-neutral-500 dark:text-neutral-400">
        {t.cart.loading}
      </div>
    )
  }

  if (!cart || cart.items.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-16 text-center">
        <h1 className="text-2xl font-bold">{t.cart.empty}</h1>
        <Link
          to="/products"
          search={{ sort: 'stock_desc', page: 1 }}
          className={`${buttonPrimaryClassName} mx-auto mt-6 w-fit`}
        >
          {t.cart.continueShopping}
        </Link>
      </div>
    )
  }

  async function handleQuantityChange(cartItemId: string, quantity: number) {
    setError(null)
    try {
      if (quantity <= 0) {
        await removeItem(cartItemId)
      } else {
        await updateQuantity(cartItemId, quantity)
      }
    } catch (err) {
      setError(getErrorMessage(err))
    }
  }

  async function handleRemove(cartItemId: string) {
    setError(null)
    try {
      await removeItem(cartItemId)
    } catch (err) {
      setError(getErrorMessage(err))
    }
  }

  async function handleApplyDiscount(event?: React.FormEvent) {
    event?.preventDefault()
    if (!discountInput.trim()) return
    setDiscountError(null)
    setApplyingDiscount(true)
    const promoCtx = { path: '/cart', brand: storefrontScope.brand, flags }
    try {
      await applyDiscountCode(discountInput)
      setDiscountInput('')
      trackPromoResult(true, 'typed', promoCtx)
    } catch (err) {
      setDiscountError(getErrorMessage(err))
      trackPromoResult(false, 'typed', promoCtx)
    } finally {
      setApplyingDiscount(false)
    }
  }

  async function handleRemoveDiscount() {
    setDiscountError(null)
    try {
      await removeDiscountCode()
    } catch (err) {
      setDiscountError(getErrorMessage(err))
    }
  }

  const discount = cart.discount
  // Only adds shipping once the fee is actually known (a saved region, or
  // free over the threshold) — an unknown region shows "Total before
  // shipping" rather than guessing.
  const estimatedTotalCents =
    isPh && shippingQuote.known
      ? totalCents + shippingQuote.feeCents
      : totalCents

  function handleCheckoutClick() {
    if (!cart) return
    trackCheckoutEvent({
      cartId: cart.id,
      eventType: 'cart_checkout_clicked',
      brand: storefrontScope.brand,
      metadata: {
        item_count: itemCount,
        subtotal_cents: subtotalCents,
        source: 'cart_page',
      },
    })
  }

  function formatDiscountRate(type: string, value: number): string {
    return type === 'fixed_amount'
      ? `${formatPrice(value)} off`
      : `${value}% off`
  }
  const discountLabel = discount
    ? discount.type === 'free_shipping'
      ? t.cart.freeShippingLabel
      : formatDiscountRate(discount.type, discount.value)
    : null

  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <h1 className="text-3xl font-bold tracking-tight">{t.cart.title}</h1>

      <CartStockWarning issues={cart.stockIssues} className="mt-4" />

      {error && (
        <p className="mt-4 rounded-md bg-red-50 px-4 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </p>
      )}

      <ul className="mt-8 divide-y divide-neutral-200 dark:divide-neutral-800">
        {cart.items.map((item) => {
          const variantLabel = [
            item.variant.size,
            item.variant.color,
            item.variant.style,
          ]
            .filter(Boolean)
            .join(' / ')
          const imageUrl = item.variant.product.images[0]
          const itemDiscount = discount?.itemBreakdown.find(
            (b) => b.cartItemId === item.id,
          )
          const discountedUnits = itemDiscount?.discountedUnits ?? 0
          const lineTotalCents = item.quantity * item.price_cents_snapshot
          // Uses this item's own discountedAmountCents (not a blanket
          // percentage) since a stacked discount may not cover every item
          // the same way — see AppliedCartDiscount.itemBreakdown's doc
          // comment.
          const discountedLineCents = itemDiscount
            ? lineTotalCents - itemDiscount.discountedAmountCents
            : null

          return (
            <li key={item.id} className="flex gap-4 py-5">
              <div className="h-24 w-20 shrink-0 overflow-hidden rounded-lg bg-neutral-100 dark:bg-neutral-900">
                {imageUrl && (
                  <img
                    src={imageUrl}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                )}
              </div>

              <div className="flex flex-1 flex-col justify-between">
                <div>
                  <p className="font-medium text-neutral-900 dark:text-white">
                    {item.variant.product.name}
                  </p>
                  {variantLabel && (
                    <p className="text-sm text-neutral-500 dark:text-neutral-400">
                      {variantLabel}
                    </p>
                  )}
                  {item.variant.is_pre_order && (
                    <>
                      <span className="mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-400">
                        Pre-Order
                      </span>
                      <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                        {item.variant.pre_order_arrival_note ||
                          'Ships within 10 days'}
                      </p>
                    </>
                  )}
                  {discountedUnits > 0 && (
                    <p className="text-xs font-medium text-green-700 dark:text-green-400">
                      {t.cart.discountAppliesTo(discountedUnits, item.quantity)}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleQuantityChange(item.id, item.quantity - 1)
                      }
                      className="h-7 w-7 rounded-full border border-neutral-300 text-sm hover:border-neutral-900 dark:border-neutral-700 dark:hover:border-white"
                    >
                      −
                    </button>
                    <span className="w-6 text-center text-sm">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleQuantityChange(item.id, item.quantity + 1)
                      }
                      className="h-7 w-7 rounded-full border border-neutral-300 text-sm hover:border-neutral-900 dark:border-neutral-700 dark:hover:border-white"
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemove(item.id)}
                    className="text-sm text-neutral-400 hover:text-neutral-900 dark:text-neutral-500 dark:hover:text-white"
                  >
                    {t.cart.remove}
                  </button>
                </div>
              </div>

              {discountedLineCents != null ? (
                <div className="whitespace-nowrap text-right">
                  <p className="text-sm text-neutral-400 line-through dark:text-neutral-600">
                    {formatPrice(lineTotalCents)}
                  </p>
                  <p className="font-medium text-green-700 dark:text-green-400">
                    {formatPrice(discountedLineCents)}
                  </p>
                </div>
              ) : (
                <p className="whitespace-nowrap font-medium text-neutral-900 dark:text-white">
                  {formatPrice(lineTotalCents)}
                </p>
              )}
            </li>
          )
        })}
      </ul>

      <div className="mt-8 border-t border-neutral-200 pt-6 dark:border-neutral-800">
        {cart.freeGift && (
          <p className="mb-5 rounded-md bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            {cart.freeGift.itemsNeeded > 0
              ? t.cart.freeGiftNudge(cart.freeGift.itemsNeeded)
              : t.cart.freeGiftUnlocked}
          </p>
        )}
        {cart.bundleNudge && (
          <p className="mb-5 rounded-md bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            {t.cart.bundleNudge(
              cart.bundleNudge.itemsNeeded,
              formatDiscountRate(cart.bundleNudge.type, cart.bundleNudge.value),
            )}
          </p>
        )}
        {/* Only a real customer-entered code gets the "applied [Remove]"
            treatment — an automatic store-wide/collection sale isn't
            something the customer did, so it just shows up in the price
            breakdown below instead, with no banner to remove. */}
        {discount?.code ? (
          <div className="mb-5 flex items-center justify-between rounded-md bg-green-50 px-4 py-3 dark:bg-green-950/30">
            <div>
              <p className="text-sm font-medium text-green-800 dark:text-green-300">
                {t.cart.applied(discount.code)}
              </p>
              <p className="text-xs text-green-700 dark:text-green-400">
                {discountLabel}
                {discount.stackedWith.map((stacked) => (
                  <span key={stacked.title}>
                    {' '}
                    {t.cart.stackedWithSale(stacked.title)} (
                    {formatDiscountRate(stacked.type, stacked.value)})
                  </span>
                ))}
              </p>
              <AffiliateSaleNote affiliate={discount.affiliate} />
            </div>
            <button
              type="button"
              onClick={handleRemoveDiscount}
              className="text-sm text-green-700 underline hover:text-green-900 dark:text-green-400 dark:hover:text-green-200"
            >
              {t.cart.remove}
            </button>
          </div>
        ) : flags.ff_promo_link ? null : (
          <form onSubmit={handleApplyDiscount} className="mb-5 flex gap-2">
            <input
              value={discountInput}
              onChange={(e) => setDiscountInput(e.target.value)}
              placeholder={t.cart.discountCodePlaceholder}
              className={`${inputClassName} flex-1`}
            />
            <button
              type="submit"
              disabled={applyingDiscount}
              className={buttonSecondaryClassName}
            >
              {applyingDiscount ? t.cart.applying : t.cart.apply}
            </button>
          </form>
        )}
        {discountError && !flags.ff_promo_link && (
          <p className="mb-5 text-sm text-red-700 dark:text-red-400">
            {discountError}
          </p>
        )}

        <div className="flex items-center justify-between">
          <span className="text-neutral-600 dark:text-neutral-400">
            {t.cart.subtotal}
          </span>
          <span className="font-medium text-neutral-900 dark:text-white">
            {formatPrice(subtotalCents)}
          </span>
        </div>
        {isPh && (
          <CartShippingLine
            quote={shippingQuote}
            region={shippingRegion}
            onPick={(zone) => {
              setShippingRegion({ zone })
              trackStorefrontEvent({
                eventType: 'shipping_region_selected',
                path: '/cart',
                brand: storefrontScope.brand,
                metadata: { zone, source: 'cart_page' },
              })
            }}
          />
        )}
        <DiscountBreakdown
          discount={discount}
          totalCents={discountCents}
          formatPrice={formatPrice}
          label={t.cart.discount}
          className="mt-2 flex items-center justify-between text-green-700 dark:text-green-400"
        />
        <div className="mt-3 flex items-center justify-between border-t border-neutral-200 pt-3 text-lg font-semibold dark:border-neutral-800">
          <span>
            {isPh
              ? shippingQuote.known || shippingQuote.isFree
                ? 'Estimated total'
                : 'Total before shipping'
              : t.cart.total}
          </span>
          <span>{formatPrice(estimatedTotalCents)}</span>
        </div>
        {!isPh && (
          <p className="mt-2 text-right text-xs text-neutral-500 dark:text-neutral-400">
            {t.cart.shippingNote}
          </p>
        )}
        {flags.ff_promo_link && discount && !discount.code && (
          <SaleAppliedLine />
        )}
        {flags.ff_promo_link && !discount?.code && (
          <HaveACodeLink
            value={discountInput}
            onChange={setDiscountInput}
            onApply={() => void handleApplyDiscount()}
            applying={applyingDiscount}
            applyLabel={t.cart.apply}
            applyingLabel={t.cart.applying}
            placeholder={t.cart.discountCodePlaceholder}
            path="/cart"
            brand={storefrontScope.brand}
          />
        )}
        {flags.ff_promo_link && discountError && (
          <p className="mt-2 text-sm text-red-700 dark:text-red-400">
            {discountError}
          </p>
        )}
      </div>

      {isPh ? (
        <FreeShippingBar quote={shippingQuote} className="mt-6 mb-2" />
      ) : (
        <FreeShippingNudge
          progress={freeShippingProgressForBrowsing(
            subtotalCents - discountCents,
            itemCount,
          )}
          className="mt-6 mb-2 text-center text-xs font-medium text-neutral-600 dark:text-neutral-400"
        />
      )}

      {/* Desktop: inline, full width under the summary. */}
      <div className="mt-6 hidden sm:block">
        <Link
          to="/checkout"
          onClick={handleCheckoutClick}
          className={`${buttonPrimaryClassName} w-full! py-4! text-base!`}
        >
          {t.cart.checkout}
        </Link>
        {flags.ff_promo_link && <SecureCheckoutLine />}
      </div>

      {/* Mobile: pinned to the bottom of the screen with the total, so the
          next step is always one thumb-tap away however long the cart is.
          The spacer keeps the last bit of the page from hiding behind it. */}
      <div className="h-24 sm:hidden" aria-hidden="true" />
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-neutral-200 bg-white/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:hidden dark:border-neutral-800 dark:bg-neutral-950/95">
        <div className="mb-2 flex items-baseline justify-between text-sm">
          <span className="text-neutral-600 dark:text-neutral-400">
            {isPh ? (
              shippingQuote.known || shippingQuote.isFree ? (
                <>
                  Estimated total{' '}
                  <span className="text-xs">
                    ({shippingQuote.isFree ? 'free shipping' : 'incl. shipping'}
                    )
                  </span>
                </>
              ) : (
                <>
                  Total <span className="text-xs">(+ shipping)</span>
                </>
              )
            ) : (
              <>
                {t.cart.total}{' '}
                <span className="text-xs">({t.cart.shippingNote})</span>
              </>
            )}
          </span>
          <span className="font-semibold text-neutral-900 dark:text-white">
            {formatPrice(estimatedTotalCents)}
          </span>
        </div>
        <Link
          to="/checkout"
          onClick={handleCheckoutClick}
          className={`${buttonPrimaryClassName} w-full! py-4! text-base!`}
        >
          {t.cart.checkout}
        </Link>
      </div>
    </div>
  )
}
