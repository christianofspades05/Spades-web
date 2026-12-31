/**
 * TikTok only started stamping the LIVE's id on orders during Sep 16, 2026,
 * so orders can be matched to LIVEs from the 17th (store time) on.
 */
export const ORDERS_TRACED_SINCE = '2026-09-17'
const TRACED_SINCE_MS = Date.parse(`${ORDERS_TRACED_SINCE}T00:00:00+08:00`)

export interface LiveOrderTotals {
  orders: number
  sales_cents: number
  cancelled_orders: number
  cancelled_cents: number
}

export interface LiveSales {
  /** TikTok's own figure. Includes cancelled orders. */
  tiktokCents: number
  /** Orders bought in the LIVE and cancelled within 3 days after it. Failed
   *  deliveries aren't counted. */
  cancelledCents: number
  /** TikTok's figure less cancelledCents: the owner's rule. */
  realCents: number
  /** Orders marked as bought in the LIVE, before cancellations. TikTok's
   *  figure is usually higher: it also credits orders it doesn't mark. */
  markedCents: number
  orders: number
  cancelledOrders: number
}

/** null when the LIVE is too old for its orders to be traced. */
export function liveOrderSales(
  startedAt: string,
  tiktokCents: number,
  totals: LiveOrderTotals | undefined,
): Omit<LiveSales, 'tiktokCents'> | null {
  if (Date.parse(startedAt) < TRACED_SINCE_MS) return null
  const t = totals ?? {
    orders: 0,
    sales_cents: 0,
    cancelled_orders: 0,
    cancelled_cents: 0,
  }
  return {
    cancelledCents: t.cancelled_cents,
    // A LIVE that just ended can have orders TikTok hasn't added up yet.
    realCents: Math.max(tiktokCents - t.cancelled_cents, 0),
    markedCents: t.sales_cents,
    orders: t.orders,
    cancelledOrders: t.cancelled_orders,
  }
}

export interface LiveSalesSummary extends LiveSales {
  /** Part of realCents with no LIVE id on the order, so it can't be checked
   *  for cancellations. */
  untracedCents: number
  /** LIVEs with sales that are too old to trace. */
  untraceableLives: number
}

export function summarizeLiveSales(
  lives: {
    tiktokCents: number
    sales: Omit<LiveSales, 'tiktokCents'> | null
  }[],
): LiveSalesSummary {
  const sum: LiveSalesSummary = {
    tiktokCents: 0,
    cancelledCents: 0,
    realCents: 0,
    markedCents: 0,
    orders: 0,
    cancelledOrders: 0,
    untracedCents: 0,
    untraceableLives: 0,
  }
  for (const { tiktokCents, sales } of lives) {
    sum.tiktokCents += tiktokCents
    if (!sales) {
      if (tiktokCents > 0) sum.untraceableLives++
      continue
    }
    sum.cancelledCents += sales.cancelledCents
    sum.realCents += sales.realCents
    sum.markedCents += sales.markedCents
    sum.orders += sales.orders
    sum.cancelledOrders += sales.cancelledOrders
    sum.untracedCents += Math.max(tiktokCents - sales.markedCents, 0)
  }
  return sum
}
