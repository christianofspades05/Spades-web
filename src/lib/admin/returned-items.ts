/**
 * Pure helpers for the admin Returned Items checklist (client-safe).
 *
 * A "parcel" is one order's worth of goods a channel says came back to us
 * on a given day:
 *  - buyer_return: a TikTok Shop / Shopee return the platform completed
 *    (returns.status refunded/received, dated by resolved_at). Several
 *    returns rows for one order (one per SKU) are one parcel.
 *  - rts: a failed delivery that the courier sends back (cancelled orders
 *    classified RTS the same way the Return Intelligence report does),
 *    dated by cancelled_at.
 */

import type { OrderCancellationReason, OrderSource } from '#/types/entities'

export const RETURNED_PARCEL_KINDS = ['buyer_return', 'rts'] as const
export type ReturnedParcelKind = (typeof RETURNED_PARCEL_KINDS)[number]

/**
 * What staff found when they checked a parcel:
 *  - received: arrived complete
 *  - missing_items: arrived with some units missing (recorded per line in
 *    order_missing_items, so they show on the Missing Items page)
 *  - wrong_items: arrived with different items than were sold (the note
 *    says what came back)
 *  - no_parcel: refund only, nothing was shipped back (buyer returns)
 */
export const RETURNED_PARCEL_OUTCOMES = [
  'received',
  'missing_items',
  'wrong_items',
  'no_parcel',
] as const
export type ReturnedParcelOutcome = (typeof RETURNED_PARCEL_OUTCOMES)[number]

/** Checked, but the parcel isn't right — needs follow-up. */
export const RETURNED_PARCEL_ISSUE_OUTCOMES: readonly ReturnedParcelOutcome[] =
  ['missing_items', 'wrong_items']

export function isIssueOutcome(
  outcome: ReturnedParcelOutcome | null | undefined,
): boolean {
  return outcome === 'missing_items' || outcome === 'wrong_items'
}

/** 'received' here means every checked parcel (any outcome). */
export const RETURNED_ITEMS_FILTERS = [
  'all',
  'missing',
  'received',
  'issues',
] as const
export type ReturnedItemsFilter = (typeof RETURNED_ITEMS_FILTERS)[number]

/** TikTok has no failed-delivery cancel reason; this detail string is the
 *  signal (see classifyOrderOutcome in server/admin/analytics.ts). */
export const TIKTOK_FAILED_DELIVERY_DETAIL = 'Package delivery failed'

export function isRtsOrder(
  order: {
    source?: string
    status: string
    cancellation_reason: OrderCancellationReason | null
    cancellation_detail: string | null
  },
  /** The order had shipped before it was cancelled. */
  shippedBeforeCancel = false,
): boolean {
  if (order.status !== 'cancelled') return false
  return (
    order.cancellation_reason === 'failed_delivery' ||
    (order.cancellation_reason === 'platform_cancelled' &&
      (order.cancellation_detail === TIKTOK_FAILED_DELIVERY_DETAIL ||
        isShopeeShippedCancel(order, shippedBeforeCancel)))
  )
}

/**
 * Shopee gives no reason when it cancels an order, but one it cancels after
 * the parcel shipped is a failed delivery coming back to the warehouse.
 */
export function isShopeeShippedCancel(
  order: {
    source?: string
    cancellation_reason: OrderCancellationReason | null
  },
  shippedBeforeCancel: boolean,
): boolean {
  return (
    order.source === 'shopee' &&
    order.cancellation_reason === 'platform_cancelled' &&
    shippedBeforeCancel
  )
}

/**
 * What staff found for one product in the parcel (migration 0164):
 *  - received: every unit is back (and goes back into stock)
 *  - missing: some or all units aren't in the parcel (the rest go back
 *    into stock; the shortfall shows on Missing Items)
 *  - wrong: a different item came back instead (note says what)
 */
export const RETURNED_ITEM_OUTCOMES = ['received', 'missing', 'wrong'] as const
export type ReturnedItemOutcome = (typeof RETURNED_ITEM_OUTCOMES)[number]

export interface ReturnedItemCheck {
  outcome: ReturnedItemOutcome
  quantityReceived: number
  /** Units this check put back into stock — 0 when an earlier restock
   *  (cancelling with "Restock inventory") already covered them. */
  restockedQuantity: number
  note: string | null
  checkedAt: string
  checkedByName: string | null
}

export interface ReturnedParcelItem {
  /** The order line, or null when a marketplace return row couldn't be
   *  matched to one (missing units can't be recorded against it). */
  orderItemId: string | null
  name: string
  variant: string | null
  quantity: number
  /** Units already recorded missing on the Missing Items page. */
  missingQuantity: number
  check: ReturnedItemCheck | null
}

export interface ReturnedParcelCheck {
  outcome: ReturnedParcelOutcome | null
  note: string | null
  checkedAt: string | null
  checkedByName: string | null
}

export interface ReturnedParcel {
  /** `${kind}:${orderId}` — the identity a check is saved against. */
  key: string
  orderId: string
  orderNumber: string
  kind: ReturnedParcelKind
  source: OrderSource
  customerName: string
  items: ReturnedParcelItem[]
  /** The order's own shipment tracking (outbound waybill). */
  trackingNumber: string | null
  carrier: string | null
  /** Buyer returns only: the buyer's return parcel waybill, which differs
   *  from the order's own (TikTok Shop gives it once the buyer ships).
   *  Failed deliveries come back under the original tracking. */
  returnTrackingNumber: string | null
  returnCarrier: string | null
  reason: string
  /** When the channel says it came back (resolved_at / cancelled_at). */
  returnedAt: string
  /** Store-local (Manila) YYYY-MM-DD of returnedAt. */
  dateKey: string
  valueCents: number
  check: ReturnedParcelCheck | null
  /** A website order staff added by scanning its tracking number (the
   *  order itself isn't cancelled by that). */
  scanned: boolean
  /** Unboxing videos (migration 0165), newest first; deleted ones after
   *  30 days stay listed with deleted: true. */
  videos?: ReturnedParcelVideo[]
}

export interface ReturnedParcelVideo {
  id: string
  durationSeconds: number
  createdAt: string
  recordedByName: string | null
  /** Removed by the 30-day cleanup. */
  deleted: boolean
}

/** Unboxing videos are kept this long, then deleted (daily cron). */
export const RETURNED_PARCEL_VIDEO_RETENTION_DAYS = 30
/** Recording stops by itself after this long. */
export const RETURNED_PARCEL_VIDEO_MAX_SECONDS = 5 * 60
export const RETURNED_PARCEL_VIDEO_BUCKET = 'returned-parcel-videos'

/**
 * The parcel's overall outcome from its item checks: null until every
 * product is checked, then the worst of them (different > missing >
 * received). Kept in returned_parcel_checks.outcome by the server so the
 * day's totals and filters work off one field.
 */
export function parcelOutcomeFromItems(
  items: {
    orderItemId: string | null
    check: Pick<ReturnedItemCheck, 'outcome'> | null
  }[],
): ReturnedParcelOutcome | null {
  const matched = items.filter((i) => i.orderItemId)
  if (matched.length === 0 || matched.some((i) => !i.check)) return null
  if (matched.some((i) => i.check?.outcome === 'wrong')) return 'wrong_items'
  if (matched.some((i) => i.check?.outcome === 'missing')) {
    return 'missing_items'
  }
  return 'received'
}

/** Ticked as a whole parcel before checks went per product (no stock was
 *  moved by those ticks). */
export function isLegacyParcelCheck(
  p: Pick<ReturnedParcel, 'check' | 'items'>,
): boolean {
  const outcome = p.check?.outcome
  return !!outcome && outcome !== 'no_parcel' && p.items.every((i) => !i.check)
}

export function parcelKey(kind: ReturnedParcelKind, orderId: string): string {
  return `${kind}:${orderId}`
}

/** Any outcome recorded: staff have physically checked it. */
export function isParcelSettled(p: Pick<ReturnedParcel, 'check'>): boolean {
  return p.check?.outcome != null
}

export interface ReturnedItemsSummary {
  expected: number
  /** Every checked parcel, whatever the outcome. */
  checked: number
  received: number
  missingItems: number
  wrongItems: number
  noParcel: number
  /** Not checked yet. */
  missing: number
  missingValueCents: number
}

export function summarizeParcels(
  parcels: Pick<ReturnedParcel, 'check' | 'valueCents'>[],
): ReturnedItemsSummary {
  const summary: ReturnedItemsSummary = {
    expected: parcels.length,
    checked: 0,
    received: 0,
    missingItems: 0,
    wrongItems: 0,
    noParcel: 0,
    missing: 0,
    missingValueCents: 0,
  }
  for (const p of parcels) {
    const outcome = p.check?.outcome ?? null
    if (outcome === null) {
      summary.missing += 1
      summary.missingValueCents += p.valueCents
      continue
    }
    summary.checked += 1
    if (outcome === 'received') summary.received += 1
    else if (outcome === 'missing_items') summary.missingItems += 1
    else if (outcome === 'wrong_items') summary.wrongItems += 1
    else summary.noParcel += 1
  }
  return summary
}

export function filterParcels<T extends Pick<ReturnedParcel, 'check'>>(
  parcels: T[],
  filter: ReturnedItemsFilter,
): T[] {
  if (filter === 'missing') return parcels.filter((p) => !isParcelSettled(p))
  if (filter === 'received') return parcels.filter((p) => isParcelSettled(p))
  if (filter === 'issues') {
    return parcels.filter((p) => isIssueOutcome(p.check?.outcome))
  }
  return parcels
}

export type ReturnedParcelKindFilter = 'all' | ReturnedParcelKind

export function filterParcelsByKind<T extends Pick<ReturnedParcel, 'kind'>>(
  parcels: T[],
  kind: ReturnedParcelKindFilter,
): T[] {
  return kind === 'all' ? parcels : parcels.filter((p) => p.kind === kind)
}

/**
 * Free-text search over what staff read off a parcel: order number,
 * tracking number, customer, items/sizes, reason and note. Every word must
 * match somewhere (case-insensitive), so "jt002 xl" narrows to that parcel.
 */
export function matchesParcelSearch(
  p: Pick<
    ReturnedParcel,
    | 'orderNumber'
    | 'customerName'
    | 'trackingNumber'
    | 'returnTrackingNumber'
    | 'items'
    | 'reason'
    | 'check'
  >,
  query: string,
): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = [
    p.orderNumber,
    p.customerName,
    p.trackingNumber ?? '',
    p.returnTrackingNumber ?? '',
    p.reason,
    p.check?.note ?? '',
    ...p.items.flatMap((i) => [i.name, i.variant ?? '']),
  ]
    .join(' ')
    .toLowerCase()
  return words.every((w) => haystack.includes(w))
}

/** Groups parcels by Manila date, newest day first, each day oldest
 *  parcel first (the order they'd have come off the truck). */
export function groupParcelsByDate<T extends ReturnedParcel>(
  parcels: T[],
): { dateKey: string; parcels: T[] }[] {
  const byDate = new Map<string, T[]>()
  for (const p of parcels) {
    const list = byDate.get(p.dateKey) ?? []
    list.push(p)
    byDate.set(p.dateKey, list)
  }
  return Array.from(byDate.entries())
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([dateKey, list]) => ({
      dateKey,
      parcels: [...list].sort((a, b) =>
        a.returnedAt.localeCompare(b.returnedAt),
      ),
    }))
}

export interface DayProgress {
  dateKey: string
  expected: number
  checked: number
}

/** Checked / expected parcels for each of the given days (days with no
 *  parcels included, as 0/0), in the order given. */
export function progressByDay(
  parcels: Pick<ReturnedParcel, 'dateKey' | 'check'>[],
  dateKeys: string[],
): DayProgress[] {
  const byDay = new Map(
    dateKeys.map((d) => [d, { dateKey: d, expected: 0, checked: 0 }]),
  )
  for (const p of parcels) {
    const day = byDay.get(p.dateKey)
    if (!day) continue
    day.expected += 1
    if (isParcelSettled(p)) day.checked += 1
  }
  return dateKeys.map((d) => byDay.get(d) as DayProgress)
}

/** YYYY-MM-DD shifted by whole days (calendar math, no timezone). */
export function shiftDateKey(dateKey: string, days: number): string {
  const d = new Date(`${dateKey}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export interface BuyerReturnRowInput {
  id: string
  order_id: string
  order_item_id: string | null
  reason: string
  quantity: number
  refund_amount_cents: number | null
  resolved_at: string
  return_tracking_number?: string | null
  return_carrier?: string | null
}

export interface OrderLineInput {
  id: string
  order_id: string
  product_name_snapshot: string
  variant_label_snapshot: string | null
  quantity: number
  line_total_cents: number
}

/**
 * Folds one order's completed returns rows into the parcel's items,
 * reason, date and value. Rows the sync couldn't match to an order line
 * show as an unmatched item so staff know to open the order.
 */
export function buildBuyerReturnParts(
  rows: BuyerReturnRowInput[],
  linesById: Map<string, OrderLineInput>,
  missingByLine: Map<string, number>,
  checkByLine: Map<string, ReturnedItemCheck> = new Map(),
): Pick<
  ReturnedParcel,
  | 'items'
  | 'reason'
  | 'returnedAt'
  | 'valueCents'
  | 'returnTrackingNumber'
  | 'returnCarrier'
> {
  const items: ReturnedParcelItem[] = []
  // Every SKU row of one return shares the buyer's single return parcel.
  const withTracking = rows.find((r) => r.return_tracking_number)
  const reasons: string[] = []
  let returnedAt = rows[0]?.resolved_at ?? ''
  let valueCents = 0
  for (const r of rows) {
    const line = r.order_item_id ? linesById.get(r.order_item_id) : undefined
    items.push(
      line
        ? {
            orderItemId: line.id,
            name: line.product_name_snapshot,
            variant: line.variant_label_snapshot,
            quantity: r.quantity,
            missingQuantity: missingByLine.get(line.id) ?? 0,
            check: checkByLine.get(line.id) ?? null,
          }
        : {
            orderItemId: null,
            name: 'Item not matched (see order)',
            variant: null,
            quantity: r.quantity,
            missingQuantity: 0,
            check: null,
          },
    )
    const reason = r.reason.trim()
    if (reason && !reasons.includes(reason)) reasons.push(reason)
    if (r.resolved_at < returnedAt) returnedAt = r.resolved_at
    valueCents += r.refund_amount_cents ?? 0
  }
  return {
    items,
    reason: reasons.join(' · ') || 'Return',
    returnedAt,
    valueCents,
    returnTrackingNumber: withTracking?.return_tracking_number ?? null,
    returnCarrier: withTracking?.return_carrier ?? null,
  }
}

/** A failed delivery comes back as the whole order. */
export function buildRtsParts(
  lines: OrderLineInput[],
  missingByLine: Map<string, number>,
  checkByLine: Map<string, ReturnedItemCheck> = new Map(),
): Pick<
  ReturnedParcel,
  'items' | 'valueCents' | 'returnTrackingNumber' | 'returnCarrier'
> {
  return {
    returnTrackingNumber: null,
    returnCarrier: null,
    items: lines.map((l) => ({
      orderItemId: l.id,
      name: l.product_name_snapshot,
      variant: l.variant_label_snapshot,
      quantity: l.quantity,
      missingQuantity: missingByLine.get(l.id) ?? 0,
      check: checkByLine.get(l.id) ?? null,
    })),
    valueCents: lines.reduce((sum, l) => sum + l.line_total_cents, 0),
  }
}
