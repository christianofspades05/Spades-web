import { OrderCreatorFinance } from '#/components/admin/OrderCreatorFinance'
import { discountBreakdownLabel } from '#/lib/discounts/breakdown'
import { orderHasCreatorAttribution } from '#/server/admin/creators'
import { useEffect, useRef, useState } from 'react'
import {
  createFileRoute,
  Link,
  notFound,
  useNavigate,
  useRouter,
} from '@tanstack/react-router'
import {
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  TrendingUp,
  Wallet,
} from 'lucide-react'
import {
  cancelOrder,
  getAdjacentOrderIds,
  getOrderById,
  resendOrderConfirmation,
  updateOrderNotes,
  updateOrderStatus,
  upsertShipment,
} from '#/server/admin/orders'
import { getVariantsAvailableStock } from '#/server/admin/inventory'
import {
  CALL_ATTEMPTS_BEFORE_CANCEL,
  getOrderCallState,
  logUnansweredCall,
  resolveOrderCall,
} from '#/server/admin/order-calls'
import type { OrderCallState } from '#/server/admin/order-calls'
import type { AdjacentOrderIds, OrderWithDetails } from '#/server/admin/orders'
import {
  createOrderEmailAttachmentUploadUrl,
  listOrderEmailMessages,
  sendOrderEmail,
} from '#/server/admin/order-emails'
import type { OrderEmailMessage } from '#/server/admin/order-emails'
import { getSupabaseBrowserClient } from '#/lib/supabase/client'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import { formatShippingAddress } from '#/lib/checkout/shipping-address'
import type { OrderShippingAddress } from '#/lib/checkout/shipping-address'
import { formatOrderItemsForCopy } from '#/lib/utils/order-items-text'
import { stripQuotedReply } from '#/lib/utils/email-reply'
import { isOrderItemsEditable } from '#/lib/admin/order-editability'
import { PageHeader } from '#/components/admin/PageHeader'
import { Card } from '#/components/admin/Card'
import { Badge, StatusBadge } from '#/components/admin/Badge'
import { CopyButton } from '#/components/admin/CopyButton'
import { OrderItemsEditor } from '#/components/admin/OrderItemsEditor'
import { PackingPhotoCard } from '#/components/admin/PackingPhotoCard'
import {
  MissingItemBadge,
  MissingItemsCard,
} from '#/components/admin/MissingItemsCard'
import { ParcelRestockCard } from '#/components/admin/ParcelRestockCard'
import {
  LalamoveBookingPanel,
  LalamoveLocationCard,
  LalamovePickupPhotoCard,
  LalamoveRefreshButton,
} from '#/components/admin/LalamoveBookingPanel'
import {
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
  labelClassName,
} from '#/components/admin/ui'
import type {
  OrderCancellationReason,
  OrderSource,
  OrderStatus,
  ReturnStatus,
  ShipmentStatus,
} from '#/types/entities'

// Covers all 4 reasons (including platform_cancelled, for marketplace-synced
// cancellations) since this displays whatever an already-cancelled order's
// reason actually is. Distinct from the narrower CANCELLATION_REASON_LABELS
// below, which only powers the manual-cancel dialog's dropdown — staff can't
// pick "cancelled on marketplace" as a reason themselves.
const ALL_CANCELLATION_REASON_LABELS: Record<OrderCancellationReason, string> =
  {
    failed_delivery: 'Failed Delivery',
    customer_request: 'Customer Request',
    out_of_stock: 'Out of Stock',
    platform_cancelled: 'Cancelled on Marketplace',
    payment_expired: 'Payment Never Completed',
  }

const SOURCE_LABELS: Record<OrderSource, string> = {
  storefront: 'Online Store',
  admin: 'Admin (manual)',
  tiktok_shop: 'TikTok Shop',
  shopee: 'Shopee',
  lazada: 'Lazada',
}

// Spades/Ysrael/Aspire 365 share this database, distinguished by which
// storefront the order was placed on — see server/storefront/domain.ts.
const BRAND_LABELS: Record<string, string> = {
  spades: 'Spades',
  ysrael: 'Ysrael',
  aspire365: 'Aspire 365',
}

const RETURN_STATUS_LABELS: Record<ReturnStatus, string> = {
  requested: 'Requested',
  approved: 'Approved — awaiting item',
  received: 'Item received',
  refunded: 'Refunded',
  rejected: 'Rejected / cancelled',
}

// Mirrors ALLOWED_TRANSITIONS in src/server/admin/orders.ts — that map is the
// enforced source of truth; this one only limits the dropdown's options.
// 'cancelled' is deliberately left out here — cancelling has its own panel
// (with the restock choice) below instead of living in this dropdown.
const NEXT_STATUSES: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ['paid', 'failed'],
  paid: ['processing', 'refunded'],
  processing: ['packed'],
  packed: ['shipped'],
  shipped: ['delivered'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
  failed: [],
}

const CANCELLABLE_STATUSES = new Set<OrderStatus>([
  'pending_payment',
  'paid',
  'processing',
  'packed',
])

type CancellationReason =
  'failed_delivery' | 'customer_request' | 'out_of_stock'

const CANCELLATION_REASON_LABELS: Record<CancellationReason, string> = {
  failed_delivery: 'Failed delivery',
  customer_request: 'Customer request',
  out_of_stock: 'Out of stock',
}

const SHIPMENT_STATUSES: ShipmentStatus[] = [
  'in_transit',
  'out_for_delivery',
  'delivered',
  'failed',
  'returned_to_sender',
]

const CARRIER_OPTIONS = ['J&T', 'SPX', 'DHL']

/** The marketplace's regular (non-sale) selling price for this item: the
 *  variant's real current base price marked up by the connection's price
 *  markup % — see OrderWithDetails.marketplacePriceMarkupPercent's doc
 *  comment for why this is computed forward from the real catalog price
 *  rather than reverse-engineered from what was actually charged (an
 *  active sale at charge time makes that reverse math wrong). */
function markedUpPriceCents(
  basePriceCents: number,
  markupPercent: number,
): number {
  return Math.round(basePriceCents * (1 + markupPercent / 100))
}

export const Route = createFileRoute('/admin/orders/$orderId')({
  loader: async ({ params }) => {
    const [order, adjacent, emails, hasCreatorAttribution] = await Promise.all([
      getOrderById({ data: { id: params.orderId } }),
      getAdjacentOrderIds({ data: { id: params.orderId } }),
      listOrderEmailMessages({ data: { orderId: params.orderId } }),
      orderHasCreatorAttribution({ data: { orderId: params.orderId } }),
    ])
    if (!order) throw notFound()
    return { order, adjacent, emails, hasCreatorAttribution }
  },
  component: OrderDetailPage,
})

// Swipe left → next order, swipe right → previous order. Ignored when the
// gesture is more vertical than horizontal (a scroll), or too short to be
// deliberate.
const SWIPE_MIN_DISTANCE_PX = 60

function OrderDetailPage() {
  const { staff } = Route.useRouteContext()
  const {
    order,
    adjacent,
    emails,
    hasCreatorAttribution,
  }: {
    order: OrderWithDetails
    adjacent: AdjacentOrderIds
    emails: OrderEmailMessage[]
    hasCreatorAttribution: boolean
  } = Route.useLoaderData()
  const router = useRouter()
  const navigate = useNavigate()
  const address = order.shipping_address as unknown as OrderShippingAddress
  const fullAddress = formatShippingAddress(address)
  const itemsCopyText = formatOrderItemsForCopy(order.order_items)
  const isCancelled = order.status === 'cancelled'
  const missingByItem = new Map(
    order.missing_items.map((m) => [m.order_item_id, m]),
  )
  // A parcel can only come back once it has left: show the Missing Items
  // card from shipped onward (and whenever something is already recorded).
  const showMissingItems =
    order.missing_items.length > 0 ||
    ['shipped', 'delivered', 'cancelled', 'refunded', 'failed'].includes(
      order.status,
    )
  // Distinguishes an online (Xendit) order still awaiting payment
  // confirmation from a COD order, which is *supposed* to sit at
  // pending_payment until delivery — both share the same status, so
  // without this check fulfillment could mistake an unpaid online order
  // for one that's just awaiting COD collection. Xendit's own invoice
  // expiry (5 min, see place-order.ts) + its EXPIRED webhook (xendit.ts)
  // is what actually cancels this in the normal case;
  // api/cron/expire-unpaid-orders.ts is just a 15-minute backstop in case
  // that webhook never arrives.
  const isUnpaidOnline = order.status === 'pending_payment' && !order.is_cod
  const [editingItems, setEditingItems] = useState(false)
  const [resendingConfirmation, setResendingConfirmation] = useState(false)
  const [resendResult, setResendResult] = useState<string | null>(null)

  async function handleResendConfirmation() {
    setResendingConfirmation(true)
    setResendResult(null)
    try {
      const result = await resendOrderConfirmation({
        data: { orderId: order.id },
      })
      setResendResult(`Sent to ${result.email}.`)
    } catch (err) {
      setResendResult(getErrorMessage(err))
    } finally {
      setResendingConfirmation(false)
    }
  }

  const touchStart = useRef({ x: 0, y: 0 })
  function handleTouchStart(e: React.TouchEvent) {
    touchStart.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    }
  }
  function handleTouchEnd(e: React.TouchEvent) {
    const dx = e.changedTouches[0].clientX - touchStart.current.x
    const dy = e.changedTouches[0].clientY - touchStart.current.y
    if (
      Math.abs(dx) < SWIPE_MIN_DISTANCE_PX ||
      Math.abs(dx) < Math.abs(dy) * 1.5
    ) {
      return
    }
    const targetOrderId =
      dx < 0 ? adjacent.nextOrderId : adjacent.previousOrderId
    if (targetOrderId) {
      navigate({
        to: '/admin/orders/$orderId',
        params: { orderId: targetOrderId },
      })
    }
  }

  return (
    <div
      className="w-full px-4 py-6 sm:px-8 sm:py-10"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {hasCreatorAttribution && (
        <OrderCreatorFinance
          key={order.id}
          orderId={order.id}
          isCod={order.is_cod}
          role={staff.role}
        />
      )}
      <PageHeader
        title={
          <div className="flex items-center gap-1">
            <span>{order.order_number}</span>
            <Link
              to="/admin/orders/$orderId"
              params={{ orderId: adjacent.previousOrderId ?? order.id }}
              aria-disabled={!adjacent.previousOrderId}
              aria-label="Previous order"
              className={`rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900 ${
                !adjacent.previousOrderId
                  ? 'pointer-events-none opacity-30'
                  : ''
              }`}
            >
              <ChevronLeft size={18} />
            </Link>
            <Link
              to="/admin/orders/$orderId"
              params={{ orderId: adjacent.nextOrderId ?? order.id }}
              aria-disabled={!adjacent.nextOrderId}
              aria-label="Next order"
              className={`rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900 ${
                !adjacent.nextOrderId ? 'pointer-events-none opacity-30' : ''
              }`}
            >
              <ChevronRight size={18} />
            </Link>
          </div>
        }
        subtitle={`${order.customer.email} · Placed ${new Date(
          order.placed_at,
        ).toLocaleDateString('en-US', {
          month: 'long',
          day: 'numeric',
          year: 'numeric',
        })} at ${new Date(order.placed_at).toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
        })}`}
        action={
          <div className="flex items-center gap-2">
            {order.brand !== 'spades' && (
              <Badge tone="neutral">
                {BRAND_LABELS[order.brand] ?? order.brand}
              </Badge>
            )}
            <StatusBadge status={order.status} kind="order" />
            <button
              type="button"
              disabled={resendingConfirmation}
              onClick={() => void handleResendConfirmation()}
              className={buttonSecondaryClassName}
            >
              {resendingConfirmation ? 'Sending…' : 'Resend confirmation'}
            </button>
          </div>
        }
      />

      {resendResult && (
        <p className="mb-4 text-right text-sm text-neutral-500">
          {resendResult}
        </p>
      )}

      {isCancelled && (
        <div className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          This order was cancelled
          {order.cancellation_reason &&
            ` (${ALL_CANCELLATION_REASON_LABELS[order.cancellation_reason]})`}
          {order.cancelled_at &&
            ` on ${new Date(order.cancelled_at).toLocaleDateString('en-US', {
              month: 'long',
              day: 'numeric',
              year: 'numeric',
            })}`}
          .
          {order.cancellation_detail && (
            <span className="mt-1 block font-normal text-red-700">
              {order.source === 'storefront' || order.source === 'admin'
                ? order.cancellation_detail
                : `${SOURCE_LABELS[order.source]} says: "${order.cancellation_detail}"`}
            </span>
          )}
          {order.missing_items.length > 0 && (
            <span className="mt-1 block font-normal text-red-700">
              Not returned by the courier:{' '}
              {order.order_items
                .filter((item) => missingByItem.has(item.id))
                .map((item) => {
                  const m = missingByItem.get(item.id)
                  return `${item.product_name_snapshot}${item.variant_label_snapshot ? ` (${item.variant_label_snapshot})` : ''} ×${m?.quantity_missing ?? 0}${m?.reported ? ' (reported)' : ' (not reported yet)'}`
                })
                .join(', ')}
            </span>
          )}
        </div>
      )}

      {isUnpaidOnline && (
        <div className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
          Payment not yet confirmed — do not ship. This order will auto-cancel
          and release its reserved stock if payment isn't completed within 5
          minutes of being placed.
        </div>
      )}

      {order.shipping_method === 'lalamove' && (
        <div className="mb-6 rounded-lg border border-orange-300 bg-orange-50 px-4 py-3 text-sm font-semibold text-orange-900">
          🛵 This order ships via Lalamove — book it from the Lalamove Orders
          page or the panel below, not a standard courier.
        </div>
      )}

      {order.has_pre_order_items && !isCancelled && (
        <div
          className={`mb-6 rounded-lg border px-4 py-3 text-sm font-semibold ${
            order.pre_order_ready_at
              ? 'border-green-300 bg-green-50 text-green-900'
              : 'border-amber-300 bg-amber-50 text-amber-900'
          }`}
        >
          {order.pre_order_ready_at
            ? 'Pre-order stock has arrived — safe to fulfill normally.'
            : "This order contains a pre-order item whose stock hasn't arrived yet — do not fulfill until it does. Mark it arrived from the Pre-Orders page."}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:col-span-2">
          <Card className={isCancelled ? 'p-5 opacity-60' : 'p-5'}>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
                Items
              </h2>
              <div className="flex items-center gap-2">
                {!editingItems && isOrderItemsEditable(order) && (
                  <button
                    type="button"
                    onClick={() => setEditingItems(true)}
                    className={buttonSecondaryClassName}
                  >
                    Edit items
                  </button>
                )}
                <CopyButton value={itemsCopyText} label="Copy items" />
              </div>
            </div>
            {editingItems ? (
              <OrderItemsEditor
                order={order}
                onCancel={() => setEditingItems(false)}
                onSaved={() => {
                  setEditingItems(false)
                  router.invalidate()
                }}
              />
            ) : (
              <div className={isCancelled ? 'line-through decoration-2' : ''}>
                <ul className="flex flex-col divide-y divide-neutral-100">
                  {order.order_items.map((item) => {
                    const priceBreakdown =
                      order.marketplacePriceMarkupPercent != null &&
                      item.current_price_cents != null
                        ? (() => {
                            const orpCents = item.current_price_cents
                            const markedUp = markedUpPriceCents(
                              orpCents,
                              order.marketplacePriceMarkupPercent,
                            )
                            const markupDeltaCents = markedUp - orpCents
                            // The REAL seller discount, straight from the
                            // marketplace's own order data (order.discount_cents
                            // — TikTok's payment.seller_discount / Shopee's
                            // income.seller_discount, set by staff directly in
                            // that marketplace's own seller dashboard), shared
                            // across this order's items by revenue weight. NOT
                            // a comparison of this item's marked-up price
                            // against what was charged — that gap is just
                            // catalog drift (this connection's markup % or the
                            // variant's price_cents can change after the order
                            // was placed) and has nothing to do with any real
                            // discount, so showing it as one used to double-
                            // count against this same real discount already
                            // shown in Order Total below.
                            const sellerDiscountCents =
                              order.discount_cents > 0 &&
                              order.subtotal_cents > 0
                                ? Math.round(
                                    (order.discount_cents *
                                      item.line_subtotal_cents) /
                                      order.subtotal_cents,
                                  )
                                : 0
                            return {
                              orpCents,
                              markedUp,
                              markupDeltaCents,
                              sellerDiscountCents,
                            }
                          })()
                        : null

                    return (
                      <li
                        key={item.id}
                        className="flex flex-col gap-3 py-3 text-sm"
                      >
                        <div className="flex items-center gap-3">
                          {item.image_url ? (
                            <img
                              src={item.image_url}
                              alt=""
                              className="h-14 w-14 shrink-0 rounded-md border border-neutral-200 object-cover"
                            />
                          ) : (
                            <div className="h-14 w-14 shrink-0 rounded-md border border-neutral-200 bg-neutral-50" />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-neutral-900 underline decoration-neutral-300 underline-offset-2 md:no-underline">
                              {item.product_name_snapshot}
                            </p>
                            <p className="text-neutral-500">
                              {item.variant_label_snapshot &&
                                `${item.variant_label_snapshot} · `}
                              Qty {item.quantity}
                            </p>
                            {missingByItem.has(item.id) && (
                              <div className="mt-1">
                                <MissingItemBadge
                                  missing={missingByItem.get(item.id)!}
                                />
                              </div>
                            )}
                          </div>
                          <p className="font-medium text-neutral-900">
                            {formatCentsAsPHP(item.line_total_cents)}
                          </p>
                        </div>

                        {priceBreakdown && (
                          <details
                            className="rounded-lg border border-neutral-200 bg-neutral-50"
                            open={order.order_items.length === 1}
                          >
                            <summary className="cursor-pointer select-none p-3 text-xs font-semibold uppercase tracking-wide text-neutral-500">
                              Price Breakdown
                            </summary>
                            <div className="flex flex-col gap-1 px-3 pb-3 text-xs">
                              <div className="flex justify-between text-neutral-600">
                                <span>Original Retail Price</span>
                                <span>
                                  {formatCentsAsPHP(priceBreakdown.orpCents)}
                                </span>
                              </div>
                              <div className="flex justify-between text-neutral-600">
                                <span>
                                  {SOURCE_LABELS[order.source]} Markup (+
                                  {order.marketplacePriceMarkupPercent}%)
                                </span>
                                <span className="font-medium text-emerald-600">
                                  +
                                  {formatCentsAsPHP(
                                    priceBreakdown.markupDeltaCents,
                                  )}
                                </span>
                              </div>
                              <div className="flex justify-between border-t border-neutral-200 pt-1 font-medium text-neutral-700">
                                <span>{SOURCE_LABELS[order.source]} Price</span>
                                <span>
                                  {formatCentsAsPHP(priceBreakdown.markedUp)}
                                </span>
                              </div>
                              {priceBreakdown.sellerDiscountCents > 0 && (
                                <div className="flex justify-between text-neutral-600">
                                  <span>Seller Discount</span>
                                  <span className="font-medium text-red-600">
                                    -
                                    {formatCentsAsPHP(
                                      priceBreakdown.sellerDiscountCents,
                                    )}
                                  </span>
                                </div>
                              )}
                              <div className="flex justify-between border-t border-neutral-200 pt-1 font-semibold text-neutral-900">
                                <span>Selling Price</span>
                                <span>
                                  {formatCentsAsPHP(item.unit_price_cents)}
                                </span>
                              </div>
                            </div>
                          </details>
                        )}
                      </li>
                    )
                  })}
                </ul>
                {order.source === 'shopee' || order.source === 'tiktok_shop' ? (
                  <>
                    <div
                      className={`mt-4 grid grid-cols-1 gap-3 ${
                        order.platform_fee_breakdown.length > 0
                          ? 'sm:grid-cols-2'
                          : ''
                      }`}
                    >
                      <div className="rounded-lg border border-neutral-200 p-3">
                        <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-neutral-900">
                          <Wallet size={16} className="text-neutral-400" />
                          Order Total
                        </div>
                        <div className="flex flex-col gap-1 text-xs">
                          <div className="flex justify-between text-neutral-600">
                            <span>Subtotal</span>
                            <span>
                              {formatCentsAsPHP(order.subtotal_cents)}
                            </span>
                          </div>
                          {order.discount_breakdown?.length
                            ? order.discount_breakdown.map((part, index) => (
                                <div
                                  key={index}
                                  className="flex justify-between text-neutral-600"
                                >
                                  <span>
                                    {discountBreakdownLabel(
                                      part,
                                      formatCentsAsPHP,
                                    )}
                                  </span>
                                  <span className="font-medium text-red-600">
                                    -{formatCentsAsPHP(part.amountCents)}
                                  </span>
                                </div>
                              ))
                            : order.discount_cents > 0 && (
                                <div className="flex justify-between text-neutral-600">
                                  <span>
                                    Discount
                                    {order.discount && (
                                      <span className="text-neutral-400">
                                        {' '}
                                        ({order.discount.title}
                                        {order.discount.code
                                          ? ` – ${order.discount.code}`
                                          : ''}
                                        )
                                      </span>
                                    )}
                                  </span>
                                  <span className="font-medium text-red-600">
                                    -{formatCentsAsPHP(order.discount_cents)}
                                  </span>
                                </div>
                              )}
                          {order.platform_discount_cents > 0 && (
                            <div className="flex justify-between text-neutral-600">
                              <span>
                                {SOURCE_LABELS[order.source]} Platform Discount
                              </span>
                              <span className="font-medium text-red-600">
                                -
                                {formatCentsAsPHP(
                                  order.platform_discount_cents,
                                )}
                              </span>
                            </div>
                          )}
                          <div className="flex justify-between text-neutral-600">
                            <span>Shipping</span>
                            <span className="font-medium text-emerald-600">
                              +{formatCentsAsPHP(order.shipping_cents)}
                            </span>
                          </div>
                        </div>
                        <div className="mt-2 flex items-center justify-between rounded-md bg-blue-50 px-2 py-2 text-sm font-semibold text-blue-900">
                          <span>Customer Paid</span>
                          <span>{formatCentsAsPHP(order.total_cents)}</span>
                        </div>
                        <p className="mt-1 text-xs text-neutral-400">
                          What the buyer actually paid on{' '}
                          {SOURCE_LABELS[order.source]} — not your Net Sales
                          figure below, since it also nets out{' '}
                          {SOURCE_LABELS[order.source]}'s own platform-funded
                          discount, which isn't money that came out of your
                          margin.
                        </p>
                      </div>

                      {order.platform_fee_breakdown.length > 0 && (
                        <div className="rounded-lg border border-neutral-200 p-3">
                          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-neutral-900">
                            <ShieldCheck
                              size={16}
                              className="text-neutral-400"
                            />
                            {SOURCE_LABELS[order.source]} Deductions
                          </div>
                          <div className="flex flex-col gap-1 text-xs">
                            {order.platform_fee_breakdown.map((fee) => (
                              <div
                                key={fee.label}
                                className="flex justify-between text-neutral-600"
                              >
                                <span>{fee.label}</span>
                                <span className="font-medium text-red-600">
                                  -{formatCentsAsPHP(fee.amountCents)}
                                </span>
                              </div>
                            ))}
                          </div>
                          <div className="mt-2 flex flex-col gap-0.5 border-t border-neutral-200 pt-2">
                            <div className="flex items-center justify-between text-sm font-semibold text-neutral-900">
                              <span>
                                Total {SOURCE_LABELS[order.source]} Deductions
                              </span>
                              <span>
                                -{formatCentsAsPHP(order.platform_fees_cents)}
                              </span>
                            </div>
                            {order.total_cents > 0 && (
                              <p className="text-xs text-neutral-400">
                                {(
                                  (order.platform_fees_cents /
                                    order.total_cents) *
                                  100
                                ).toFixed(1)}
                                % of customer payment
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="mt-3 flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
                      <div className="flex items-center gap-2">
                        <TrendingUp size={18} className="text-emerald-600" />
                        <div>
                          <p className="text-sm font-semibold uppercase tracking-wide text-emerald-700">
                            Net Sales
                          </p>
                          <p className="text-xs text-emerald-600/80">
                            Subtotal minus your discount
                            {order.platform_fee_breakdown.length > 0 &&
                              ` and ${SOURCE_LABELS[order.source]} fees`}
                            {order.platform_fee_breakdown.some((f) =>
                              /withholding/i.test(f.label),
                            ) && ' & withholding tax'}
                            {' — never the platform-funded discount above.'}
                          </p>
                        </div>
                      </div>
                      <p className="text-xl font-bold text-emerald-700">
                        {formatCentsAsPHP(
                          order.subtotal_cents +
                            order.shipping_cents -
                            order.discount_cents -
                            order.platform_fees_cents,
                        )}
                      </p>
                    </div>
                  </>
                ) : (
                  <div className="mt-3 flex flex-col gap-1 border-t border-neutral-100 pt-3 text-sm">
                    <div className="flex justify-between text-neutral-500">
                      <span>Subtotal</span>
                      <span>{formatCentsAsPHP(order.subtotal_cents)}</span>
                    </div>
                    {order.market_markup_percent != null && (
                      <div className="flex justify-between text-neutral-500">
                        <span>
                          Market markup (+{order.market_markup_percent}%)
                        </span>
                        <span>Included in subtotal</span>
                      </div>
                    )}
                    {order.discount_breakdown?.length
                      ? order.discount_breakdown.map((part, index) => (
                          <div
                            key={index}
                            className="flex justify-between text-neutral-500"
                          >
                            <span>
                              {discountBreakdownLabel(part, formatCentsAsPHP)}
                            </span>
                            <span>-{formatCentsAsPHP(part.amountCents)}</span>
                          </div>
                        ))
                      : order.discount_cents > 0 && (
                          <div className="flex justify-between text-neutral-500">
                            <span>
                              Discount
                              {order.discount && (
                                <span className="text-neutral-400">
                                  {' '}
                                  ({order.discount.title}
                                  {order.discount.code
                                    ? ` – ${order.discount.code}`
                                    : ''}
                                  )
                                </span>
                              )}
                            </span>
                            <span>
                              -{formatCentsAsPHP(order.discount_cents)}
                            </span>
                          </div>
                        )}
                    {order.platform_discount_cents > 0 && (
                      <div className="flex justify-between text-neutral-500">
                        <span>Platform discount ({order.source})</span>
                        <span>
                          -{formatCentsAsPHP(order.platform_discount_cents)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-neutral-500">
                      <span>Shipping</span>
                      <span>{formatCentsAsPHP(order.shipping_cents)}</span>
                    </div>
                    <div className="flex justify-between font-semibold text-neutral-900">
                      <span>Total</span>
                      <span>{formatCentsAsPHP(order.total_cents)}</span>
                    </div>
                    {order.gift_card_cents > 0 && (
                      <>
                        <div className="flex justify-between text-neutral-500">
                          <span>Paid with gift card</span>
                          <span>
                            -{formatCentsAsPHP(order.gift_card_cents)}
                          </span>
                        </div>
                        <div className="flex justify-between font-semibold text-neutral-900">
                          <span>
                            {order.is_cod
                              ? 'COD to collect'
                              : order.gift_card_cents >= order.total_cents
                                ? 'Left to pay'
                                : 'Paid online'}
                          </span>
                          <span>
                            {formatCentsAsPHP(
                              Math.max(
                                0,
                                order.total_cents - order.gift_card_cents,
                              ),
                            )}
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </Card>

          {order.restock_pending_since && (
            <ParcelRestockCard
              // Re-seeds the counts when missing items change on this page.
              key={order.missing_items
                .map((m) => `${m.order_item_id}:${m.quantity_missing}`)
                .join()}
              orderId={order.id}
              items={order.order_items}
              missingItems={order.missing_items}
              pendingSince={order.restock_pending_since}
              onChanged={() => router.invalidate()}
            />
          )}

          {showMissingItems && (
            <MissingItemsCard
              orderId={order.id}
              items={order.order_items}
              missingItems={order.missing_items}
              onChanged={() => router.invalidate()}
            />
          )}

          {order.packing_photo && (
            <PackingPhotoCard message={order.packing_photo} />
          )}

          <OrderNotesCard
            orderId={order.id}
            customerNotes={order.customer_notes}
            staffNotes={order.notes}
          />

          {order.returns.length > 0 && (
            <Card className="p-5">
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">
                Returns
              </h2>
              <ul className="flex flex-col divide-y divide-neutral-100">
                {order.returns.map((ret) => (
                  <li key={ret.id} className="flex flex-col gap-1 py-3 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-neutral-900">
                        {RETURN_STATUS_LABELS[ret.status]}
                      </span>
                      <span className="text-neutral-500">
                        {new Date(ret.requested_at).toLocaleDateString(
                          'en-US',
                          { month: 'long', day: 'numeric', year: 'numeric' },
                        )}
                      </span>
                    </div>
                    <p className="text-neutral-600">
                      {ret.quantity} item{ret.quantity === 1 ? '' : 's'} —{' '}
                      {ret.reason}
                    </p>
                    {ret.refund_amount_cents !== null && (
                      <p className="text-neutral-500">
                        Refund: {formatCentsAsPHP(ret.refund_amount_cents)}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {order.shipping_method === 'lalamove' && order.lalamove_info && (
            <LalamoveLocationCard lalamoveInfo={order.lalamove_info} />
          )}

          {order.shipping_method === 'lalamove' &&
          !order.shipments[0] &&
          order.lalamove_info ? (
            <LalamoveBookingPanel
              orderId={order.id}
              lalamoveInfo={order.lalamove_info}
              onBooked={() => router.invalidate()}
            />
          ) : (
            <>
              <ShipmentForm
                orderId={order.id}
                shipment={order.shipments[0] ?? null}
                onSaved={() => router.invalidate()}
              />
              {order.shipments[0]?.carrier === 'lalamove' && (
                <>
                  <LalamoveRefreshButton
                    orderId={order.id}
                    onRefreshed={() => router.invalidate()}
                  />
                  <LalamovePickupPhotoCard
                    orderId={order.id}
                    photoUrl={order.shipments[0].pickup_photo_url}
                    onUploaded={() => router.invalidate()}
                  />
                </>
              )}
            </>
          )}

          <StatusForm
            orderId={order.id}
            status={order.status}
            onSaved={() => router.invalidate()}
          />

          {!isCancelled &&
            (order.source === 'storefront' || order.source === 'admin') && (
              <CallCustomerCard orderId={order.id} />
            )}

          <CancelOrderPanel
            orderId={order.id}
            status={order.status}
            items={order.order_items}
            onCancelled={() => router.invalidate()}
          />
        </div>

        <div className="flex flex-col gap-6">
          {order.external_order_id && (
            <Card className="p-5">
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">
                Channel
              </h2>
              <div className="flex flex-col gap-2 text-sm text-neutral-700">
                <p className="font-medium text-neutral-900">
                  {SOURCE_LABELS[order.source]}
                </p>
                <Row label={order.external_order_id}>
                  <CopyButton
                    value={order.external_order_id}
                    label="Copy order ID"
                    iconOnly
                  />
                </Row>
              </div>
            </Card>
          )}

          <Card className="p-5">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">
              Customer
            </h2>
            <Link
              to="/admin/customers/$customerId"
              params={{ customerId: order.customer.id }}
              className="text-sm font-medium text-neutral-900 hover:underline"
            >
              {order.customer.full_name ?? order.customer.email}
            </Link>
            <p className="mt-0.5 text-xs text-neutral-500">{address.email}</p>
            <div className="mt-1 flex items-center gap-1.5 text-xs text-neutral-500">
              <Link
                to="/admin/customers/$customerId"
                params={{ customerId: order.customer.id }}
                className="hover:underline"
              >
                {order.customerStats.ordersCount}{' '}
                {order.customerStats.ordersCount === 1 ? 'order' : 'orders'}
              </Link>
              <span>·</span>
              <span>
                {order.customerStats.ordersCount -
                  order.customerStats.failedDeliveryCount}
                /{order.customerStats.ordersCount} delivery rate
              </span>
            </div>

            <div className="mt-3">
              <CopyButton
                value={[
                  address.recipientName,
                  address.phone,
                  fullAddress,
                  address.landmark ? `Landmark: ${address.landmark}` : null,
                ]
                  .filter(Boolean)
                  .join('\n')}
                label="Copy all"
              />
            </div>

            <div className="mt-4 flex flex-col gap-2 text-sm text-neutral-700">
              <Row label={address.recipientName}>
                <CopyButton
                  value={address.recipientName}
                  label="Copy name"
                  iconOnly
                />
              </Row>
              <Row label={address.phone}>
                <CopyButton value={address.phone} label="Copy phone" iconOnly />
              </Row>
              <p className="pt-1 text-neutral-500">{fullAddress}</p>
              {address.landmark && (
                <p className="text-neutral-400">Landmark: {address.landmark}</p>
              )}
              <div className="pt-1">
                <CopyButton value={fullAddress} label="Copy address" />
              </div>
            </div>
          </Card>

          <OrderEmailsCard
            orderId={order.id}
            source={order.source}
            messages={emails}
            onSent={() => router.invalidate()}
          />
        </div>
      </div>
    </div>
  )
}

function Row({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span>{label}</span>
      {children}
    </div>
  )
}

const MARKETPLACE_EMAIL_SOURCES: OrderSource[] = [
  'tiktok_shop',
  'shopee',
  'lazada',
]

/** Ad-hoc per-order email thread — staff can message the customer about
 *  this specific order (e.g. a shipping delay) and see their replies,
 *  which route back here via the Resend inbound webhook once that's
 *  configured (see order-emails.ts / resend-inbound.ts). An inbound
 *  reply's bodyText only, never bodyHtml — that HTML comes straight from
 *  the customer's mail client and must never be rendered unsanitized in
 *  the admin UI. An outbound message falls back to its bodyHtml when it
 *  has no bodyText (e.g. the automatic failed-delivery/shipment-tracking
 *  templates, which are HTML-only) — safe to render as-is since every
 *  outbound body is produced by our own template functions, never by a
 *  third party. Attachments are safe to render directly (images/links
 *  only, no HTML) since the webhook already re-uploaded them to our own
 *  storage bucket. */
function OrderEmailsCard({
  orderId,
  source,
  messages,
  onSent,
}: {
  orderId: string
  source: OrderSource
  messages: OrderEmailMessage[]
  onSent: () => void
}) {
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [attachments, setAttachments] = useState<
    Array<{ filename: string; contentType: string; size: number; url: string }>
  >([])
  const [uploading, setUploading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const disabled = MARKETPLACE_EMAIL_SOURCES.includes(source)
  const MAX_ATTACHMENTS = 5

  async function handleFilesSelected(
    event: React.ChangeEvent<HTMLInputElement>,
  ) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return
    setError(null)
    setUploading(true)
    try {
      for (const file of files.slice(0, MAX_ATTACHMENTS - attachments.length)) {
        const { path, token, publicUrl } =
          await createOrderEmailAttachmentUploadUrl({
            data: { orderId, fileName: file.name },
          })
        const { error: uploadError } = await getSupabaseBrowserClient()
          .storage.from('order-email-attachments')
          .uploadToSignedUrl(path, token, file)
        if (uploadError) throw uploadError
        setAttachments((prev) => [
          ...prev,
          {
            filename: file.name,
            contentType: file.type || 'application/octet-stream',
            size: file.size,
            url: publicUrl,
          },
        ])
      }
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setUploading(false)
    }
  }

  function handleRemoveAttachment(url: string) {
    setAttachments((prev) => prev.filter((file) => file.url !== url))
  }

  async function handleSend(event: React.FormEvent) {
    event.preventDefault()
    setSending(true)
    setError(null)
    try {
      await sendOrderEmail({
        data: {
          orderId,
          subject,
          message,
          attachments: attachments.length > 0 ? attachments : undefined,
        },
      })
      setSubject('')
      setMessage('')
      setAttachments([])
      onSent()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSending(false)
    }
  }

  return (
    <Card className="p-5">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">
        Emails
      </h2>

      {disabled ? (
        <p className="mb-4 rounded-md bg-neutral-50 p-3 text-sm text-neutral-500">
          This order's contact is a {SOURCE_LABELS[source]} relay address, not
          the customer's real inbox — message them through the marketplace's own
          chat instead.
        </p>
      ) : (
        <>
          {messages.length > 0 && (
            <ul className="mb-4 flex flex-col gap-3">
              {messages.map((msg) => (
                <li
                  key={msg.id}
                  className={`rounded-md border p-3 text-sm ${
                    msg.direction === 'inbound'
                      ? 'border-blue-200 bg-blue-50'
                      : 'border-neutral-200 bg-neutral-50'
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-xs text-neutral-500">
                    <span className="font-medium text-neutral-700">
                      {msg.direction === 'inbound'
                        ? 'Customer'
                        : (msg.staffName ?? 'Staff')}
                    </span>
                    <span>
                      {new Date(msg.createdAt).toLocaleString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="font-medium text-neutral-900">{msg.subject}</p>
                  {msg.bodyText ? (
                    <p className="mt-1 whitespace-pre-line text-neutral-700">
                      {msg.direction === 'inbound'
                        ? stripQuotedReply(msg.bodyText)
                        : msg.bodyText}
                    </p>
                  ) : msg.direction === 'outbound' && msg.bodyHtml ? (
                    <div
                      className="mt-1 text-neutral-700 [&_a]:underline"
                      dangerouslySetInnerHTML={{ __html: msg.bodyHtml }}
                    />
                  ) : (
                    <p className="mt-1 text-neutral-400 italic">(no content)</p>
                  )}
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {msg.attachments.map((file) =>
                        file.contentType.startsWith('image/') ? (
                          <a
                            key={file.url}
                            href={file.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={file.filename}
                          >
                            <img
                              src={file.url}
                              alt={file.filename}
                              className="h-20 w-20 rounded-md border border-neutral-200 object-cover"
                            />
                          </a>
                        ) : (
                          <a
                            key={file.url}
                            href={file.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-700 underline"
                          >
                            {file.filename}
                          </a>
                        ),
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          <form onSubmit={handleSend} className="flex flex-col gap-3">
            <label className={labelClassName}>
              Subject
              <input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                required
                className={inputClassName}
              />
            </label>
            <label className={labelClassName}>
              Message
              <textarea
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                required
                placeholder="e.g. Your order will be delayed about 7 days due to a typhoon — sorry for the inconvenience."
                className={inputClassName}
              />
            </label>

            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.map((file) => (
                  <div key={file.url} className="relative">
                    <img
                      src={file.url}
                      alt={file.filename}
                      className="h-16 w-16 rounded-md border border-neutral-200 object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveAttachment(file.url)}
                      aria-label={`Remove ${file.filename}`}
                      className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-neutral-900 text-xs text-white"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center gap-3">
              <label
                className={`${buttonSecondaryClassName} cursor-pointer ${
                  uploading || attachments.length >= MAX_ATTACHMENTS
                    ? 'pointer-events-none opacity-50'
                    : ''
                }`}
              >
                {uploading ? 'Uploading…' : 'Attach images'}
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={handleFilesSelected}
                  disabled={uploading || attachments.length >= MAX_ATTACHMENTS}
                  className="hidden"
                />
              </label>
              <button
                type="submit"
                disabled={sending || uploading}
                className={buttonPrimaryClassName}
              >
                {sending ? 'Sending…' : 'Send email'}
              </button>
              {error && <span className="text-sm text-red-600">{error}</span>}
            </div>
          </form>
        </>
      )}
    </Card>
  )
}

function StatusForm({
  orderId,
  status,
  onSaved,
}: {
  orderId: string
  status: OrderStatus
  onSaved: () => void
}) {
  const nextOptions = NEXT_STATUSES[status]
  const [nextStatus, setNextStatus] = useState<OrderStatus | ''>('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (!nextStatus) return
    setSubmitting(true)
    setError(null)
    try {
      await updateOrderStatus({ data: { orderId, status: nextStatus } })
      setNextStatus('')
      onSaved()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Card className="p-5">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">
        Status
      </h2>
      {nextOptions.length === 0 ? (
        <p className="text-sm text-neutral-500">
          This is a terminal status — no further transitions.
        </p>
      ) : (
        <form onSubmit={handleSubmit} className="flex items-end gap-3">
          <label className={labelClassName}>
            Move to
            <select
              value={nextStatus}
              onChange={(e) => setNextStatus(e.target.value as OrderStatus)}
              className={inputClassName}
            >
              <option value="">Select…</option>
              {nextOptions.map((option) => (
                <option key={option} value={option}>
                  {option.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={submitting || !nextStatus}
            className={buttonPrimaryClassName}
          >
            {submitting ? 'Updating…' : 'Update status'}
          </button>
        </form>
      )}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </Card>
  )
}

/** Phone follow-up for this order (e.g. an out-of-stock size): log each
 *  unanswered call (which puts the order on Orders → To Call), or mark the
 *  customer reached to take it off the list. */
function CallCustomerCard({ orderId }: { orderId: string }) {
  const [state, setState] = useState<OrderCallState | null>(null)
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function load() {
    try {
      setState(await getOrderCallState({ data: { orderId } }))
    } catch (err) {
      setError(getErrorMessage(err))
    }
  }
  useEffect(() => {
    void load()
  }, [orderId])

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await action()
      setNote('')
      await load()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (!state) return null
  const attempts = state.attempts.length
  const canCancel = attempts >= CALL_ATTEMPTS_BEFORE_CANCEL

  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
          Call customer
        </h2>
        {state.onList && (
          <Badge tone={canCancel ? 'critical' : 'warning'}>
            {attempts}/{CALL_ATTEMPTS_BEFORE_CANCEL} calls
          </Badge>
        )}
      </div>
      {state.onList ? (
        <div className="flex flex-col gap-3">
          {state.reason && (
            <p className="text-sm text-neutral-700">
              Reason: <span className="font-medium">{state.reason}</span>
            </p>
          )}
          {state.attempts.length > 0 && (
            <ul className="flex flex-col gap-1 text-xs text-neutral-500">
              {state.attempts.map((a, i) => (
                <li key={a.id}>
                  Call {i + 1}: no answer ·{' '}
                  {new Date(a.createdAt).toLocaleString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                  {a.staffName ? ` · ${a.staffName}` : ''}
                  {a.note ? ` · ${a.note}` : ''}
                </li>
              ))}
            </ul>
          )}
          {canCancel && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
              No answer after {CALL_ATTEMPTS_BEFORE_CANCEL} calls — you can
              cancel this order below.
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-neutral-600">
            Called the customer and they didn&apos;t answer? Log it and this
            order goes on Orders → To Call.
          </p>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why call? e.g. Renegade S out of stock"
            maxLength={500}
            className={inputClassName}
          />
        </div>
      )}
      <div className="mt-3 flex flex-col gap-2">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note (optional)"
          maxLength={500}
          className={inputClassName}
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(() =>
                logUnansweredCall({
                  data: {
                    orderId,
                    note: note || undefined,
                    reason: !state.onList && reason ? reason : undefined,
                  },
                }),
              )
            }
            className={buttonSecondaryClassName}
          >
            No answer
          </button>
          {state.onList && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(() => resolveOrderCall({ data: { orderId } }))
              }
              className={buttonSecondaryClassName}
            >
              Customer answered — done
            </button>
          )}
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
    </Card>
  )
}

type CancelPanelItem = {
  id: string
  variant_id: string | null
  product_name_snapshot: string
  variant_label_snapshot: string | null
  quantity: number
}

function CancelOrderPanel({
  orderId,
  status,
  items,
  onCancelled,
}: {
  orderId: string
  status: OrderStatus
  items: CancelPanelItem[]
  onCancelled: () => void
}) {
  const [open, setOpen] = useState(false)
  const [restock, setRestock] = useState(true)
  const [reason, setReason] = useState<CancellationReason | ''>('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Out-of-stock lines staff ticked, keyed by order item id → the
  // available quantity to set for that variant (prefilled with live stock).
  const [outOfStock, setOutOfStock] = useState<Record<string, number | null>>(
    {},
  )
  const [liveStock, setLiveStock] = useState<Record<string, number>>({})
  const [loadingStock, setLoadingStock] = useState<string | null>(null)

  if (!CANCELLABLE_STATUSES.has(status)) return null

  async function toggleOutOfStock(item: CancelPanelItem, checked: boolean) {
    if (!checked) {
      setOutOfStock(({ [item.id]: _removed, ...rest }) => rest)
      return
    }
    setOutOfStock((prev) => ({ ...prev, [item.id]: null }))
    if (!item.variant_id) return
    setLoadingStock(item.id)
    try {
      const stock = await getVariantsAvailableStock({
        data: { variantIds: [item.variant_id] },
      })
      const live = stock[item.variant_id] ?? 0
      setLiveStock((prev) => ({ ...prev, [item.id]: live }))
      setOutOfStock((prev) =>
        item.id in prev ? { ...prev, [item.id]: live } : prev,
      )
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setLoadingStock(null)
    }
  }

  async function handleCancel() {
    if (!reason) {
      setError('Please select a reason for cancelling.')
      return
    }
    const outOfStockIds = Object.keys(outOfStock)
    if (reason === 'out_of_stock' && outOfStockIds.length === 0) {
      setError('Pick which item is out of stock.')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await cancelOrder({
        data: {
          orderId,
          restock,
          reason,
          ...(reason === 'out_of_stock'
            ? {
                outOfStockItems: outOfStockIds.map((orderItemId) => ({
                  orderItemId,
                  availableQuantity: outOfStock[orderItemId] ?? null,
                })),
              }
            : {}),
        },
      })
      onCancelled()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Card className="border-red-100 p-5">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">
        Cancel order
      </h2>
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={buttonSecondaryClassName}
        >
          Cancel order
        </button>
      ) : (
        <div className="flex flex-col gap-3">
          <label className="flex items-center gap-2 text-sm text-neutral-700">
            <input
              type="checkbox"
              checked={restock}
              onChange={(e) => setRestock(e.target.checked)}
            />
            Restock these items back into inventory
          </label>
          <select
            value={reason}
            onChange={(e) =>
              setReason(e.target.value as CancellationReason | '')
            }
            className={inputClassName}
          >
            <option value="">Reason for cancellation…</option>
            {(
              Object.keys(CANCELLATION_REASON_LABELS) as CancellationReason[]
            ).map((r) => (
              <option key={r} value={r}>
                {CANCELLATION_REASON_LABELS[r]}
              </option>
            ))}
          </select>
          {reason === 'out_of_stock' && (
            <div className="flex flex-col gap-2 rounded-md border border-neutral-200 p-3">
              <p className="text-sm font-medium text-neutral-800">
                Which item is out of stock?
              </p>
              {items.map((item) => {
                const checked = item.id in outOfStock
                const label = item.variant_label_snapshot
                  ? `${item.product_name_snapshot} · ${item.variant_label_snapshot}`
                  : item.product_name_snapshot
                return (
                  <div key={item.id} className="flex flex-col gap-2">
                    <label className="flex items-center gap-2 text-sm text-neutral-700">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          void toggleOutOfStock(item, e.target.checked)
                        }
                      />
                      {label}
                    </label>
                    {checked && item.variant_id && (
                      <div className="ml-6 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                        {loadingStock === item.id ? (
                          'Checking live stock…'
                        ) : (
                          <>
                            <span>
                              Live stock:{' '}
                              <strong>{liveStock[item.id] ?? '—'}</strong>{' '}
                              available. Set to
                            </span>
                            <input
                              type="number"
                              min="0"
                              aria-label={`Available quantity for ${label}`}
                              value={outOfStock[item.id] ?? ''}
                              onChange={(e) =>
                                setOutOfStock((prev) => ({
                                  ...prev,
                                  [item.id]:
                                    e.target.value === ''
                                      ? null
                                      : Math.max(0, Number(e.target.value)),
                                }))
                              }
                              className={`${inputClassName} w-20`}
                            />
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
              <p className="text-xs text-neutral-500">
                The stock you set is saved when you confirm the cancellation.
                Online Store customers are emailed that these items ran out.
              </p>
            </div>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={submitting || !reason || loadingStock !== null}
              onClick={handleCancel}
              className="inline-flex w-fit items-center justify-center rounded-md bg-red-600 px-3.5 py-2 text-sm font-medium text-white shadow-sm hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Cancelling…' : 'Confirm cancellation'}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className={buttonSecondaryClassName}
            >
              Never mind
            </button>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
      )}
    </Card>
  )
}

/** Customer's checkout note (read-only) plus staff's own internal notes
 *  (editable) — deliberately two separate fields (orders.customer_notes vs
 *  orders.notes) so one is never silently overwritten by the other. */
function OrderNotesCard({
  orderId,
  customerNotes,
  staffNotes,
}: {
  orderId: string
  customerNotes: string | null
  staffNotes: string | null
}) {
  const [notes, setNotes] = useState(staffNotes ?? '')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSave() {
    setSaving(true)
    setError(null)
    setSaved(false)
    try {
      await updateOrderNotes({ data: { orderId, notes } })
      setSaved(true)
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="p-5">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">
        Notes
      </h2>
      {customerNotes && (
        <div className="mb-4 rounded-md bg-neutral-50 p-3 text-sm">
          <p className="mb-1 text-xs font-semibold text-neutral-500">
            Customer note
          </p>
          <p className="text-neutral-900">{customerNotes}</p>
        </div>
      )}
      <label className={labelClassName}>
        Staff notes (internal, not visible to the customer)
        <textarea
          rows={3}
          value={notes}
          onChange={(e) => {
            setNotes(e.target.value)
            setSaved(false)
          }}
          className={inputClassName}
        />
      </label>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className={buttonSecondaryClassName}
        >
          {saving ? 'Saving…' : 'Save notes'}
        </button>
        {saved && <span className="text-sm text-emerald-600">Saved</span>}
        {error && <span className="text-sm text-red-600">{error}</span>}
      </div>
    </Card>
  )
}

function ShipmentForm({
  orderId,
  shipment,
  onSaved,
}: {
  orderId: string
  shipment: {
    carrier: string | null
    tracking_number: string | null
    tracking_url: string | null
    status: ShipmentStatus
  } | null
  onSaved: () => void
}) {
  const alreadyFulfilled = !!shipment?.tracking_number
  const isLalamoveShipment = shipment?.carrier === 'lalamove'
  const [carrier, setCarrier] = useState(shipment?.carrier ?? '')
  const [trackingNumber, setTrackingNumber] = useState(
    shipment?.tracking_number ?? '',
  )
  const [trackingUrl, setTrackingUrl] = useState(shipment?.tracking_url ?? '')
  const [status, setStatus] = useState<ShipmentStatus>(
    shipment?.status && shipment.status !== 'pending'
      ? shipment.status
      : 'in_transit',
  )
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      // Pasting a tracking number is what marks the order fulfilled — the
      // status field only matters for advancing further after that.
      const nextStatus: ShipmentStatus =
        !alreadyFulfilled && trackingNumber.trim() ? 'in_transit' : status
      await upsertShipment({
        data: {
          orderId,
          carrier: carrier || undefined,
          trackingNumber: trackingNumber || undefined,
          trackingUrl: trackingUrl || undefined,
          status: nextStatus,
        },
      })
      onSaved()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
          Fulfillment
        </h2>
        <StatusBadge
          status={alreadyFulfilled ? shipment.status : 'unfulfilled'}
          kind="shipment"
        />
      </div>
      <form onSubmit={handleSubmit} className="flex flex-wrap items-end gap-3">
        <label className={labelClassName}>
          Courier
          {isLalamoveShipment ? (
            <input
              value="Lalamove"
              disabled
              title="Booked via Lalamove — see the panel above to manage this trip."
              className={`${inputClassName} bg-neutral-100 text-neutral-500`}
            />
          ) : (
            <select
              value={carrier}
              onChange={(e) => setCarrier(e.target.value)}
              className={inputClassName}
            >
              <option value="">Select courier…</option>
              {CARRIER_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
        </label>
        <label className={labelClassName}>
          Tracking number
          <input
            value={trackingNumber}
            onChange={(e) => setTrackingNumber(e.target.value)}
            className={inputClassName}
          />
        </label>
        <label className={labelClassName}>
          Courier tracking link
          <input
            value={trackingUrl}
            onChange={(e) => setTrackingUrl(e.target.value)}
            placeholder="https://…"
            className={inputClassName}
          />
        </label>
        {alreadyFulfilled && (
          <label className={labelClassName}>
            Status
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as ShipmentStatus)}
              className={inputClassName}
            >
              {SHIPMENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="submit"
          disabled={submitting}
          className={buttonPrimaryClassName}
        >
          {submitting
            ? 'Saving…'
            : alreadyFulfilled
              ? 'Update shipment'
              : 'Mark as fulfilled'}
        </button>
      </form>
      {shipment?.tracking_url && (
        <a
          href={shipment.tracking_url}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-block text-xs text-neutral-500 underline hover:text-neutral-900"
        >
          Track this shipment ↗
        </a>
      )}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </Card>
  )
}
