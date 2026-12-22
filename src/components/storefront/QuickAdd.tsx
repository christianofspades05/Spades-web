/**
 * Quick add from a product grid: tapping a size pill on a ProductCard opens
 * this dialog instead of navigating to the product page, so a shopper
 * buying many items can add each one without leaving the grid.
 *
 * Reuses the product page's exact path: the product (variants + stock +
 * sale prices) comes from getProductBySlug, the size picker is the same
 * VariantSelector, and adding goes through useCart().addItem →
 * addCartItem, which looks up the price server-side (no price is ever sent
 * from here). The confirmation is the same AddedToCartPopup mini-cart.
 *
 * One provider sits at the root (inside CartProvider), so the home page's
 * several grids share one dialog and one confirmation instead of stacking.
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useRouteContext, useRouterState } from '@tanstack/react-router'
import { X } from 'lucide-react'
import { getProductBySlug } from '#/server/products/queries'
import type { ProductBySlugResult } from '#/server/products/queries'
import { recordVisit } from '#/server/analytics/track'
import { getOrCreateVisitorId } from '#/lib/analytics/visitor-id'
import { trackPixelEvent } from '#/lib/analytics/facebook-pixel'
import { trackCheckoutEvent } from '#/lib/analytics/checkout-tracking'
import { useCart } from '#/lib/cart/CartContext'
import { useCurrency } from '#/lib/currency/CurrencyContext'
import { useLanguage } from '#/lib/i18n/LanguageContext'
import {
  centsToMajorUnits,
  convertCents,
  effectiveCurrency,
} from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import { formatSizeLabel } from '#/lib/utils/size-order'
import { optimizedImageUrl } from '#/lib/utils/image-optimize'
import { VariantSelector } from './VariantSelector'
import type { VariantWithStock } from './VariantSelector'
import { AddedToCartPopup } from './AddedToCartPopup'
import type { AddedToCartItem } from './AddedToCartPopup'
import { buttonPrimaryClassName } from './ui'

/** What the card already knows — enough to paint the dialog's header
 *  instantly while the full product (variants, stock) loads. */
export interface QuickAddProduct {
  id: string
  slug: string
  name: string
  image: string | null
}

interface QuickAddRequest {
  product: QuickAddProduct
  size: string
}

type OpenQuickAdd = (product: QuickAddProduct, size: string) => void

const QuickAddContext = createContext<OpenQuickAdd | null>(null)

/** Null outside a QuickAddProvider — callers fall back to plain links. */
export function useQuickAdd(): OpenQuickAdd | null {
  return useContext(QuickAddContext)
}

export function QuickAddProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<QuickAddRequest | null>(null)
  const [addedItem, setAddedItem] = useState<AddedToCartItem | null>(null)
  // Bumped per open so reopening the same product/size remounts the dialog
  // fresh (quantity back to 1, stock re-read).
  const [openCount, setOpenCount] = useState(0)

  const open = useRef<OpenQuickAdd>((product, size) => {
    setAddedItem(null)
    setRequest({ product, size })
    setOpenCount((n) => n + 1)
  }).current

  return (
    <QuickAddContext.Provider value={open}>
      {children}
      {request && (
        <QuickAddDialog
          key={openCount}
          product={request.product}
          initialSize={request.size}
          onClose={() => setRequest(null)}
          onAdded={(item) => {
            setRequest(null)
            setAddedItem(item)
          }}
        />
      )}
      {addedItem && (
        <QuickAddConfirmation
          item={addedItem}
          onClose={() => setAddedItem(null)}
        />
      )}
    </QuickAddContext.Provider>
  )
}

/** The product page's AddedToCartPopup, with the same cart_view /
 *  cart_checkout_clicked tracking (source 'added_popup'). */
function QuickAddConfirmation({
  item,
  onClose,
}: {
  item: AddedToCartItem
  onClose: () => void
}) {
  const { cart, itemCount, subtotalCents, discountCents } = useCart()
  const { freeShippingProgressForBrowsing } = useCurrency()
  const { storefrontScope } = useRouteContext({ from: '__root__' })
  const cartId = cart?.id ?? null

  useEffect(() => {
    if (!cartId) return
    trackCheckoutEvent({
      cartId,
      eventType: 'cart_view',
      brand: storefrontScope.brand,
      dedupeKey: 'added_popup',
      metadata: {
        item_count: itemCount,
        subtotal_cents: subtotalCents,
        source: 'added_popup',
      },
    })
  }, [item, cartId])

  return (
    <AddedToCartPopup
      item={item}
      itemCount={itemCount}
      freeShippingProgress={freeShippingProgressForBrowsing(
        subtotalCents - discountCents,
        itemCount,
      )}
      cartSubtotalCents={subtotalCents - discountCents}
      excludeFreeShipping={cart?.discount?.excludesFreeShipping ?? false}
      onClose={onClose}
      onCheckoutClick={() => {
        if (!cartId) return
        trackCheckoutEvent({
          cartId,
          eventType: 'cart_checkout_clicked',
          brand: storefrontScope.brand,
          dedupeKey: 'added_popup',
          metadata: {
            item_count: itemCount,
            subtotal_cents: subtotalCents,
            source: 'added_popup',
          },
        })
      }}
    />
  )
}

function stockOf(variant: VariantWithStock): number {
  return variant.inventory.reduce((sum, inv) => sum + inv.quantity_available, 0)
}

/** Same rule as the product page and addCartItem: is_pre_order wins
 *  outright, and then only pre-order availability counts. */
export function purchasableQuantityOf(variant: VariantWithStock): number {
  return variant.is_pre_order ? variant.pre_order_available : stockOf(variant)
}

const QUANTITY_CAP = 20

export function QuickAddDialog({
  product,
  initialSize,
  onClose,
  onAdded,
}: {
  product: QuickAddProduct
  initialSize: string
  onClose: () => void
  onAdded: (item: AddedToCartItem) => void
}) {
  const { storefrontScope } = useRouteContext({ from: '__root__' })
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const { addItem } = useCart()
  const { currency, rates, formatPriceWithMarkup: formatPrice } = useCurrency()
  const { t } = useLanguage()

  const [full, setFull] = useState<ProductBySlugResult | undefined>()
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedVariant, setSelectedVariant] = useState<
    VariantWithStock | undefined
  >()
  const [quantity, setQuantity] = useState(1)
  const [isAdding, setIsAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const [requestedSize] = useState(() => ({ size: initialSize, nonce: 1 }))

  useEffect(() => {
    let cancelled = false
    getProductBySlug({
      data: { slug: product.slug, brand: storefrontScope.brand },
    })
      .then((result) => {
        if (cancelled) return
        if (!result) setLoadError('This product is no longer available.')
        else setFull(result)
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(getErrorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [product.slug, storefrontScope.brand])

  // Escape closes; the page behind doesn't scroll while the dialog is up.
  useEffect(() => {
    closeRef.current?.focus()
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [onClose])

  const variants = full?.variants ?? []
  const activeVariants = variants.filter((v) => v.is_active)
  // Same fallback-to-cheapest as the product page, so a price shows before
  // (or without) a valid selection.
  const displayVariant =
    selectedVariant ??
    activeVariants.reduce<VariantWithStock | undefined>(
      (lowest, v) =>
        !lowest || v.price_cents < lowest.price_cents ? v : lowest,
      undefined,
    )
  const sellingAsPreOrder = Boolean(selectedVariant?.is_pre_order)
  const purchasable = selectedVariant
    ? purchasableQuantityOf(selectedVariant)
    : 0
  const outOfStock = Boolean(selectedVariant) && purchasable <= 0
  const maxQuantity = Math.min(QUANTITY_CAP, purchasable || QUANTITY_CAP)

  // Switching to a size with less stock never leaves a quantity the server
  // would silently cut down.
  useEffect(() => {
    setQuantity((q) => Math.min(q, maxQuantity))
  }, [selectedVariant?.id, maxQuantity])

  async function handleAdd() {
    if (!selectedVariant || outOfStock || isAdding) return
    setError(null)
    setIsAdding(true)
    try {
      await addItem(selectedVariant.id, quantity)
      const target = effectiveCurrency(currency, rates)
      trackPixelEvent('AddToCart', {
        content_ids: [product.id],
        content_type: 'product',
        content_name: product.name,
        value: centsToMajorUnits(
          convertCents(selectedVariant.price_cents * quantity, target, rates),
          target,
        ),
        currency: target,
      })
      void recordVisit({
        data: {
          visitorId: getOrCreateVisitorId(),
          path: pathname,
          eventType: 'checkout_start',
          productId: product.id,
          metadata: {
            variantId: selectedVariant.id,
            quantity,
            via: 'quick_add',
          },
          brand: storefrontScope.brand,
        },
      })
      onAdded({
        image: product.image,
        productName: product.name,
        variantLabel: [
          selectedVariant.size
            ? `Size: ${formatSizeLabel(selectedVariant.size)}`
            : null,
          selectedVariant.color ? `Color: ${selectedVariant.color}` : null,
          selectedVariant.style ? `Style: ${selectedVariant.style}` : null,
          quantity > 1 ? `Qty: ${quantity}` : null,
        ]
          .filter(Boolean)
          .join(', '),
      })
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setIsAdding(false)
    }
  }

  const onSale =
    displayVariant?.salePriceCents != null &&
    displayVariant.salePriceCents < displayVariant.price_cents

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div
        aria-hidden="true"
        data-testid="quick-add-backdrop"
        onClick={onClose}
        className="absolute inset-0 bg-black/50"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Add ${product.name} to cart`}
        className="relative max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-neutral-900 shadow-xl sm:rounded-2xl dark:bg-neutral-950 dark:text-white"
      >
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 flex size-9 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-white"
        >
          <X className="size-5" />
        </button>

        <div className="flex gap-4 pr-8">
          {product.image ? (
            <img
              src={optimizedImageUrl(product.image, 256)}
              alt=""
              className="size-24 shrink-0 rounded-lg bg-neutral-100 object-contain dark:bg-neutral-900"
            />
          ) : (
            <div className="size-24 shrink-0 rounded-lg bg-neutral-100 dark:bg-neutral-900" />
          )}
          <div className="min-w-0">
            <p className="text-base font-semibold leading-snug">
              {product.name}
            </p>
            {displayVariant?.is_pre_order && (
              <span className="mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-400">
                Pre-Order
              </span>
            )}
            {displayVariant &&
              (onSale ? (
                <p className="mt-1 text-lg font-semibold text-red-600 dark:text-red-400">
                  <span className="sf-sale-price">
                    {formatPrice(displayVariant.salePriceCents!)}
                  </span>
                  <span className="ml-2 text-sm font-normal text-neutral-400 line-through dark:text-neutral-600">
                    {formatPrice(displayVariant.price_cents)}
                  </span>
                </p>
              ) : (
                <p className="mt-1 text-lg font-semibold">
                  {formatPrice(displayVariant.price_cents)}
                  {displayVariant.compare_at_price_cents != null &&
                    displayVariant.compare_at_price_cents >
                      displayVariant.price_cents && (
                      <span className="ml-2 text-sm font-normal text-neutral-400 line-through dark:text-neutral-600">
                        {formatPrice(displayVariant.compare_at_price_cents)}
                      </span>
                    )}
                </p>
              ))}
          </div>
        </div>

        <div className="mt-5">
          {loadError ? (
            <p className="text-sm text-red-700 dark:text-red-400">
              {loadError}
            </p>
          ) : !full ? (
            <p className="py-6 text-center text-sm text-neutral-500">
              Loading sizes…
            </p>
          ) : (
            <VariantSelector
              variants={full.variants}
              onVariantChange={setSelectedVariant}
              requestedSize={requestedSize}
            />
          )}
        </div>

        {full && (
          <div className="mt-5 flex items-center gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Decrease quantity"
                disabled={quantity <= 1}
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                className="h-10 w-10 rounded-full border border-neutral-300 hover:border-neutral-900 disabled:opacity-40 dark:border-neutral-700 dark:hover:border-white"
              >
                −
              </button>
              <span
                className="w-8 text-center"
                aria-live="polite"
                aria-label={`Quantity ${quantity}`}
              >
                {quantity}
              </span>
              <button
                type="button"
                aria-label="Increase quantity"
                disabled={quantity >= maxQuantity}
                onClick={() => setQuantity((q) => Math.min(maxQuantity, q + 1))}
                className="h-10 w-10 rounded-full border border-neutral-300 hover:border-neutral-900 disabled:opacity-40 dark:border-neutral-700 dark:hover:border-white"
              >
                +
              </button>
            </div>
            <button
              type="button"
              disabled={!selectedVariant || outOfStock || isAdding}
              onClick={() => void handleAdd()}
              className={`${buttonPrimaryClassName} flex-1 justify-center`}
            >
              {outOfStock
                ? t.product.outOfStock
                : !selectedVariant
                  ? t.product.selectOptions
                  : isAdding
                    ? t.product.adding
                    : sellingAsPreOrder
                      ? 'Pre-Order'
                      : t.product.addToCart}
            </button>
          </div>
        )}

        {sellingAsPreOrder && !outOfStock && (
          <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">
            This is a pre-order —{' '}
            {selectedVariant?.pre_order_arrival_note || 'ships within 10 days'}.
            Can't be checked out with regular in-stock items, and Cash on
            Delivery isn't available for it.
          </p>
        )}

        {error && (
          <p className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p>
        )}

        <Link
          to="/products/$slug"
          params={{ slug: product.slug }}
          search={
            selectedVariant?.size ? { size: selectedVariant.size } : undefined
          }
          preload={false}
          onClick={onClose}
          className="mt-4 block text-center text-sm font-medium text-neutral-600 underline underline-offset-2 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
        >
          View full details
        </Link>
      </div>
    </div>
  )
}
