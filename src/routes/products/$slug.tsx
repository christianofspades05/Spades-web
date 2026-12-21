import { useEffect, useRef, useState } from 'react'
import {
  createFileRoute,
  notFound,
  useCanGoBack,
  useNavigate,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import { getProductPageData } from '#/server/products/product-page'
import { recordVisit } from '#/server/analytics/track'
import { queueStorefrontVisit } from '#/lib/analytics/event-queue'
import { getOrCreateVisitorId } from '#/lib/analytics/visitor-id'
import { trackPixelEvent } from '#/lib/analytics/facebook-pixel'
import { trackCheckoutEvent } from '#/lib/analytics/checkout-tracking'
import { useCart } from '#/lib/cart/CartContext'
import { useCurrency } from '#/lib/currency/CurrencyContext'
import { useLanguage } from '#/lib/i18n/LanguageContext'
import type { Translations } from '#/lib/i18n/translations'
import {
  centsToMajorUnits,
  convertCents,
  effectiveCurrency,
} from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import { formatSizeLabel, sizeKey } from '#/lib/utils/size-order'
import { useCardSizesVariant, useMySize } from '#/lib/experiments/card-sizes'
import { ImageGallery } from '#/components/storefront/ImageGallery'
import { VariantSelector } from '#/components/storefront/VariantSelector'
import type { VariantWithStock } from '#/components/storefront/VariantSelector'
import { ProductGrid } from '#/components/storefront/ProductGrid'
import { PaymentBadges } from '#/components/storefront/PaymentBadges'
import { ProductShippingLine } from '#/components/storefront/ShippingEstimate'
import {
  BuyBoxReviews,
  ProductReviewsList,
  ReviewsRatingLink,
  useScrollToReviewsOnLoad,
} from '#/components/storefront/ProductReviews'
import {
  ProductJsonLd,
  buildProductJsonLd,
} from '#/components/storefront/ProductJsonLd'
import { STOREFRONT_BRAND_LABELS } from '#/lib/validation/admin/storefront-sections'
import { AddedToCartPopup } from '#/components/storefront/AddedToCartPopup'
import { ProductFitsGallery } from '#/components/storefront/ProductFitsGallery'
import type { AddedToCartItem } from '#/components/storefront/AddedToCartPopup'
import {
  buttonPrimaryClassName,
  buttonSecondaryClassName,
} from '#/components/storefront/ui'
import { STOREFRONT_CACHE_HEADERS } from '#/lib/utils/cache-control'
import { StickyAddToCart } from '#/components/storefront/StickyAddToCart'
import { useFeatureFlags } from '#/lib/feature-flags'

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function formatVariantLabel(
  t: Translations,
  variant: VariantWithStock,
): string {
  const parts: string[] = []
  if (variant.size)
    parts.push(
      `${capitalize(t.product.size)}: ${formatSizeLabel(variant.size)}`,
    )
  if (variant.color)
    parts.push(`${capitalize(t.product.color)}: ${variant.color}`)
  if (variant.style)
    parts.push(`${capitalize(t.product.style)}: ${variant.style}`)
  return parts.join(', ')
}

export const Route = createFileRoute('/products/$slug')({
  headers: () => STOREFRONT_CACHE_HEADERS,
  // ?upload=1 (from the review-request email's "Upload your fit" link)
  // opens the photo upload form straight away.
  // ?size=L (from a product card's size chip) preselects that size.
  validateSearch: (
    search: Record<string, unknown>,
  ): { upload?: 1; size?: string } => ({
    ...(search.upload === 1 || search.upload === '1' ? { upload: 1 } : {}),
    ...(typeof search.size === 'string' &&
    /^[A-Za-z0-9]{1,6}$/.test(search.size)
      ? { size: search.size.toUpperCase() }
      : {}),
  }),
  loader: async ({ params, context }) => {
    // A single createServerFn call instead of 3 separate ones — see
    // server/products/product-page.ts for why that's a real reduction in
    // Vercel requests, not just code shape.
    const { product, related, reviews, fits, canonicalUrl } =
      await getProductPageData({
        data: { slug: params.slug, brand: context.storefrontScope.brand },
      })
    if (!product) throw notFound()

    return { product, related, reviews, fits, canonicalUrl }
  },
  component: ProductPage,
})

function ProductPage() {
  const { product, related, reviews, fits, canonicalUrl } =
    Route.useLoaderData()
  const { upload: openUploadFromLink, size: sizeFromLink } = Route.useSearch()
  const { storefrontScope } = Route.useRouteContext()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const { cart, addItem, itemCount, subtotalCents, discountCents } = useCart()
  const navigate = useNavigate()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const {
    currency,
    rates,
    formatPriceWithMarkup: formatPrice,
    freeShippingProgressForBrowsing,
  } = useCurrency()
  const { t, language } = useLanguage()

  useScrollToReviewsOnLoad()
  const reviewsTracking = {
    productId: product.id,
    path: pathname,
    brand: storefrontScope.brand,
  }
  const activeVariants = product.variants.filter((v) => v.is_active)
  const jsonLd = buildProductJsonLd({
    name: product.name,
    description: product.description,
    images: product.images,
    url: canonicalUrl,
    brandName: STOREFRONT_BRAND_LABELS[storefrontScope.brand],
    lowPriceCents: Math.min(...activeVariants.map((v) => v.price_cents)),
    highPriceCents: Math.max(...activeVariants.map((v) => v.price_cents)),
    inStock: activeVariants.some(
      (v) =>
        v.inventory.some((inv) => inv.quantity_available > 0) ||
        (v.is_pre_order && v.pre_order_available > 0),
    ),
    reviews: reviews.reviews,
    averageRating: reviews.averageRating,
  })

  const [selectedVariant, setSelectedVariant] = useState<
    VariantWithStock | undefined
  >()
  const [quantity, setQuantity] = useState(1)
  const [isAdding, setIsAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [addedItem, setAddedItem] = useState<AddedToCartItem | null>(null)
  // Set by the fits gallery's "Shop this size" — VariantSelector picks it.
  const [requestedSize, setRequestedSize] = useState<
    { size: string; nonce: number } | undefined
  >()
  const buyBoxRef = useRef<HTMLDivElement>(null)
  const flags = useFeatureFlags()

  // Preselect a size: the card chip's ?size= first, else the shopper's
  // saved My size (card-sizes A/B test, B) when it's in stock here.
  const cardSizesVariant = useCardSizesVariant()
  const mySize = useMySize()
  useEffect(() => {
    const wanted = sizeFromLink ?? (cardSizesVariant === 'B' ? mySize : null)
    if (!wanted) return
    const inStock = activeVariants.some(
      (v) =>
        v.size != null &&
        sizeKey(v.size) === sizeKey(wanted) &&
        (v.inventory.some((inv) => inv.quantity_available > 0) ||
          (v.is_pre_order && v.pre_order_available > 0)),
    )
    if (inStock) {
      setRequestedSize((prev) => ({
        size: wanted,
        nonce: (prev?.nonce ?? 0) + 1,
      }))
    }
  }, [product.id, sizeFromLink, cardSizesVariant, mySize])

  function shopSize(size: string) {
    setRequestedSize((prev) => ({ size, nonce: (prev?.nonce ?? 0) + 1 }))
    buyBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  useEffect(() => {
    const lowestPriceCents = Math.min(
      ...product.variants.map((v) => v.price_cents),
    )
    const target = effectiveCurrency(currency, rates)
    trackPixelEvent('ViewContent', {
      content_ids: [product.id],
      content_type: 'product',
      content_name: product.name,
      value: centsToMajorUnits(
        convertCents(lowestPriceCents, target, rates),
        target,
      ),
      currency: target,
    })
    // Feeds the admin Product Analytics "Low Visitors" tab — a distinct
    // 'product_view' event (not the generic 'page_view' VisitTracker.tsx
    // already fires on this same route change), so it's additive and never
    // touches the existing page_view-based Visitors/Home dashboard numbers.
    queueStorefrontVisit({
      visitorId: getOrCreateVisitorId(),
      path: pathname,
      eventType: 'product_view',
      productId: product.id,
      brand: storefrontScope.brand,
    })
    // Only re-fire if the visitor lands on a different product's page —
    // deliberately excludes currency/rates so switching currency mid-visit
    // doesn't double-count this event; it just reflects whatever currency
    // was active the moment the product page was viewed.
  }, [product.id])

  // Description and reviews sit in boxes capped to a fixed height so long
  // content scrolls instead of growing the page — but the title/rating
  // block above the description isn't the same height as the size
  // selector/payment badges block above reviews, so giving both boxes the
  // *same* fixed height doesn't make their bottoms line up. Measuring the
  // actual rendered height of each "header" (and the gallery, which sets
  // the target both columns should reach) lets each box's height be
  // computed so both columns bottom out at the same point regardless of
  // how tall either header happens to be.
  const galleryRef = useRef<HTMLDivElement>(null)
  const leftHeaderRef = useRef<HTMLDivElement>(null)
  const rightHeaderRef = useRef<HTMLDivElement>(null)
  const [boxHeights, setBoxHeights] = useState<{
    left: number
    right: number
  } | null>(null)

  useEffect(() => {
    function measure() {
      const galleryHeight = galleryRef.current?.offsetHeight ?? 0
      if (!galleryHeight) return
      const leftHeaderHeight = leftHeaderRef.current?.offsetHeight ?? 0
      const rightHeaderHeight = rightHeaderRef.current?.offsetHeight ?? 0
      setBoxHeights({
        left: Math.max(galleryHeight - leftHeaderHeight, 160),
        right: Math.max(galleryHeight - rightHeaderHeight, 160),
      })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  // Hand-translated per product (products.description_ja/description_ko/
  // description_zh — see admin/products/$productId.tsx) — falls back to the English
  // description whenever a product hasn't had its translation filled in
  // yet, rather than showing nothing.
  const localizedDescription =
    (language === 'ja'
      ? product.description_ja
      : language === 'ko'
        ? product.description_ko
        : language === 'zh'
          ? product.description_zh
          : null) || product.description

  // Shown next to the title so a price is always visible, even before the
  // shopper has picked a variant — falls back to the cheapest active
  // variant, then reflects whichever one they actually select.
  const displayVariant =
    selectedVariant ??
    product.variants
      .filter((v) => v.is_active)
      .reduce<VariantWithStock | undefined>(
        (lowest, v) =>
          !lowest || v.price_cents < lowest.price_cents ? v : lowest,
        undefined,
      )

  const availableStock =
    selectedVariant?.inventory.reduce(
      (sum, inv) => sum + inv.quantity_available,
      0,
    ) ?? 0
  // is_pre_order is an explicit staff choice and wins outright — a variant
  // flagged pre-order sells as a pre-order regardless of how much real
  // stock happens to be on hand (matches getActiveVariantStock's rule
  // server-side). Based on displayVariant (not selectedVariant) so the
  // badge near the title is visible right away — same fallback-to-cheapest
  // reasoning as the price above it — rather than only appearing once the
  // shopper actively picks a size.
  const displayIsPreOrder = Boolean(displayVariant?.is_pre_order)
  // The button/quantity/notice below, though, must track the shopper's
  // actual selection — a different size than the default display variant
  // could easily be in stock (or vice versa), and what happens on
  // "Add to Cart" has to match what's really being added.
  const sellingAsPreOrder = Boolean(selectedVariant?.is_pre_order)
  const purchasableQuantity = sellingAsPreOrder
    ? (selectedVariant?.pre_order_available ?? 0)
    : availableStock
  const outOfStock = Boolean(selectedVariant) && purchasableQuantity <= 0

  /** Shared by Add to Cart and Buy Now — same server add, same AddToCart
   *  pixel and checkout_start events (Buy Now's checkout_start just carries
   *  `via: 'buy_now'`). Buy Now then goes straight to checkout instead of
   *  showing the added-to-cart popup. */
  async function addSelectedToCart({ buyNow }: { buyNow: boolean }) {
    if (!selectedVariant || outOfStock) return
    setError(null)
    setAddedItem(null)
    setIsAdding(true)
    try {
      const updatedCart = await addItem(selectedVariant.id, quantity)
      if (!buyNow) {
        setAddedItem({
          image: product.images[0] ?? null,
          productName: product.name,
          variantLabel: formatVariantLabel(t, selectedVariant),
        })
      }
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
          metadata: buyNow
            ? { variantId: selectedVariant.id, quantity, via: 'buy_now' }
            : { variantId: selectedVariant.id, quantity },
          brand: storefrontScope.brand,
        },
      })
      if (buyNow) {
        trackCheckoutEvent({
          cartId: updatedCart.id,
          eventType: 'cart_checkout_clicked',
          brand: storefrontScope.brand,
          dedupeKey: 'buy_now',
          metadata: {
            item_count: updatedCart.items.reduce((n, i) => n + i.quantity, 0),
            subtotal_cents: updatedCart.items.reduce(
              (sum, i) => sum + i.quantity * i.price_cents_snapshot,
              0,
            ),
            source: 'buy_now',
          },
        })
        void navigate({ to: '/checkout' })
      }
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setIsAdding(false)
    }
  }

  // The added-to-cart popup is the storefront's mini-cart — count it as a
  // cart view (source 'added_popup', deduped per cart separately from the
  // cart page's own cart_view).
  const cartIdForPopup = cart?.id ?? null
  useEffect(() => {
    if (!addedItem || !cartIdForPopup) return
    trackCheckoutEvent({
      cartId: cartIdForPopup,
      eventType: 'cart_view',
      brand: storefrontScope.brand,
      dedupeKey: 'added_popup',
      metadata: {
        item_count: itemCount,
        subtotal_cents: subtotalCents,
        source: 'added_popup',
      },
    })
  }, [addedItem, cartIdForPopup])

  return (
    <div className="mx-auto max-w-6xl px-6 py-12">
      <ProductJsonLd data={jsonLd} />
      {addedItem && (
        <AddedToCartPopup
          item={addedItem}
          itemCount={itemCount}
          freeShippingProgress={freeShippingProgressForBrowsing(
            subtotalCents - discountCents,
            itemCount,
          )}
          cartSubtotalCents={subtotalCents - discountCents}
          excludeFreeShipping={cart?.discount?.excludesFreeShipping ?? false}
          onClose={() => setAddedItem(null)}
          onCheckoutClick={() => {
            if (!cartIdForPopup) return
            trackCheckoutEvent({
              cartId: cartIdForPopup,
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
      )}

      {/* Back: to wherever the shopper came from inside the store (home,
          a collection, search...), or the product list when they landed
          here directly from outside. */}
      <button
        type="button"
        onClick={() => {
          if (canGoBack) router.history.back()
          else
            void navigate({
              to: '/products',
              search: { sort: 'stock_desc', page: 1 },
            })
        }}
        className="-mt-6 mb-4 inline-flex items-center gap-1 text-sm font-medium text-neutral-600 hover:text-neutral-950 md:-mt-4 dark:text-neutral-400 dark:hover:text-white"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Back
      </button>

      <div className="grid grid-cols-1 gap-10 md:grid-cols-4">
        {/* Title + rating (+ description on desktop, nested in the same
            column so it fills the whitespace under the rating instead of
            being placed as a sibling grid item — a separate item here
            positioned via col-start would get auto-placed into whatever row
            the browser picks next, which (since the gallery column is much
            taller) landed below the entire gallery instead of directly
            under the title. Nesting keeps this column's height independent
            of the gallery's.

            The description/reviews boxes are height-capped via the
            boxHeights computed above (gallery height minus each column's
            own "header" height) rather than a shared fixed value — the
            title+rating block and the size-selector+payment-badges block
            are different heights, so a shared fixed box height left their
            bottoms misaligned. Falls back to a fixed 26rem before the
            measurement effect runs (first paint / no-JS). */}
        <div className="md:col-span-1">
          <div ref={leftHeaderRef}>
            <h1 className="text-3xl font-bold tracking-tight">
              {product.name}
            </h1>
            <ReviewsRatingLink
              averageRating={reviews.averageRating}
              reviewCount={reviews.reviewCount}
              source="title"
              tracking={reviewsTracking}
              className="mt-2"
            />
            {displayIsPreOrder && (
              <span className="mt-2 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-400">
                Pre-Order
              </span>
            )}
            {displayVariant &&
              (displayVariant.salePriceCents != null &&
              displayVariant.salePriceCents < displayVariant.price_cents ? (
                <p className="mt-2 text-2xl font-semibold text-red-600 dark:text-red-400">
                  <span className="sf-sale-price">
                    {formatPrice(displayVariant.salePriceCents)}
                  </span>
                  <span className="ml-2 text-base font-normal text-neutral-400 line-through dark:text-neutral-600">
                    {formatPrice(displayVariant.price_cents)}
                  </span>
                </p>
              ) : (
                <p className="mt-2 text-2xl font-semibold text-neutral-900 dark:text-white">
                  {formatPrice(displayVariant.price_cents)}
                  {displayVariant.compare_at_price_cents != null &&
                    displayVariant.compare_at_price_cents >
                      displayVariant.price_cents && (
                      <span className="ml-2 text-base font-normal text-neutral-400 line-through dark:text-neutral-600">
                        {formatPrice(displayVariant.compare_at_price_cents)}
                      </span>
                    )}
                </p>
              ))}
          </div>
          {localizedDescription && (
            <div
              dir="rtl"
              className="mt-6 hidden md:block md:overflow-y-auto md:pl-3"
              style={{ height: boxHeights ? boxHeights.left : '26rem' }}
            >
              <p
                dir="ltr"
                className="whitespace-pre-line text-neutral-600 dark:text-neutral-400"
              >
                {localizedDescription}
              </p>
            </div>
          )}
        </div>

        {/* Mockup */}
        <div ref={galleryRef} className="md:col-span-2 md:mt-12">
          <ImageGallery images={product.images} alt={product.name} />
        </div>

        {/* Buying selection (+ reviews on desktop, same reasoning as the title column above) */}
        <div className="md:col-span-1">
          <div ref={rightHeaderRef}>
            <div ref={buyBoxRef}>
              <VariantSelector
                variants={product.variants}
                onVariantChange={setSelectedVariant}
                requestedSize={requestedSize}
              />
            </div>

            <div className="mt-6 flex items-center gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  className="h-9 w-9 rounded-full border border-neutral-300 hover:border-neutral-900 dark:border-neutral-700 dark:hover:border-white"
                >
                  −
                </button>
                <span className="w-8 text-center">{quantity}</span>
                <button
                  type="button"
                  onClick={() =>
                    setQuantity((q) =>
                      Math.min(20, purchasableQuantity || 20, q + 1),
                    )
                  }
                  className="h-9 w-9 rounded-full border border-neutral-300 hover:border-neutral-900 dark:border-neutral-700 dark:hover:border-white"
                >
                  +
                </button>
              </div>

              <button
                type="button"
                disabled={!selectedVariant || outOfStock || isAdding}
                onClick={() => void addSelectedToCart({ buyNow: false })}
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

            {/* Skips the cart page and the popup — adds this selection and
                goes straight to checkout. Hidden until a purchasable size is
                picked, since its only job is the fast path. */}
            {selectedVariant && !outOfStock && (
              <button
                type="button"
                disabled={isAdding}
                onClick={() => void addSelectedToCart({ buyNow: true })}
                className={`${buttonSecondaryClassName} mt-3 w-full! py-3.5!`}
              >
                {t.product.buyNow}
              </button>
            )}

            {sellingAsPreOrder && !outOfStock && (
              <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">
                This is a pre-order —{' '}
                {selectedVariant?.pre_order_arrival_note ||
                  'ships within 10 days'}
                . Can't be checked out with regular in-stock items, and Cash on
                Delivery isn't available for it.
              </p>
            )}

            {error && (
              <p className="mt-3 text-sm text-red-700 dark:text-red-400">
                {error}
              </p>
            )}

            <ProductShippingLine
              productId={product.id}
              path={pathname}
              brand={storefrontScope.brand}
            />

            <BuyBoxReviews
              averageRating={reviews.averageRating}
              reviewCount={reviews.reviewCount}
              snippets={reviews.snippets}
              storeRating={reviews.storeRating}
              tracking={reviewsTracking}
            />

            <PaymentBadges />

            {/* Mobile: real-people photos right under Add to cart. Hidden
                (zero height) on desktop, so the column measuring above is
                unaffected; desktop gets the full section further down. */}
            <div className="md:hidden">
              <ProductFitsGallery
                fits={fits}
                productId={product.id}
                productName={product.name}
                brand={storefrontScope.brand}
                path={pathname}
                layout="strip"
                onShopSize={shopSize}
                openUploadOnMount={openUploadFromLink === 1}
              />
            </div>
          </div>

          <div className="hidden md:block">
            <ProductReviewsList
              reviews={reviews.reviews}
              breakdown={reviews.breakdown}
              mode="scroll"
              maxHeightPx={boxHeights?.right}
              anchorId="reviews-desktop"
            />
          </div>
        </div>
      </div>

      {/* Mobile-only: description and reviews render again here (hidden on
          desktop) in a sensible top-to-bottom order — image gallery before
          description/reviews — since on a single mobile column, nesting
          them under title/buy-box like above would push the description
          ahead of the product photos. */}
      <div className="mt-10 md:hidden">
        {localizedDescription && (
          <p className="whitespace-pre-line text-neutral-600 dark:text-neutral-400">
            {localizedDescription}
          </p>
        )}
        <ProductReviewsList
          reviews={reviews.reviews}
          breakdown={reviews.breakdown}
          mode="paginate"
          anchorId="reviews"
        />
      </div>

      <div className="hidden md:block">
        <ProductFitsGallery
          fits={fits}
          productId={product.id}
          productName={product.name}
          brand={storefrontScope.brand}
          path={pathname}
          layout="section"
          onShopSize={shopSize}
          openUploadOnMount={openUploadFromLink === 1}
        />
      </div>

      {related.length > 0 && (
        <div className="mt-20">
          <h2 className="mb-6 text-xl font-bold">You may also like</h2>
          <ProductGrid products={related} />
        </div>
      )}

      {flags.ff_bottom_nav && (
        <StickyAddToCart
          buyBoxRef={buyBoxRef}
          priceLabel={
            displayVariant
              ? formatPrice(
                  displayVariant.salePriceCents != null &&
                    displayVariant.salePriceCents < displayVariant.price_cents
                    ? displayVariant.salePriceCents
                    : displayVariant.price_cents,
                )
              : null
          }
          sizeLabel={selectedVariant?.size ?? null}
          buttonLabel={
            outOfStock
              ? t.product.outOfStock
              : !selectedVariant
                ? t.product.selectOptions
                : isAdding
                  ? t.product.adding
                  : sellingAsPreOrder
                    ? 'Pre-Order'
                    : t.product.addToCart
          }
          canAdd={Boolean(selectedVariant) && !outOfStock}
          busy={isAdding}
          onAdd={() => void addSelectedToCart({ buyNow: false })}
        />
      )}
    </div>
  )
}
