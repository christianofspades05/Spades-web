import { storeLocalMonthKey } from '#/lib/utils/date-range'

const DAY_MS = 24 * 60 * 60 * 1000
export const COHORT_WINDOW_DAYS = 30

export interface CohortOrder {
  customer_id: string
  total_cents: number
  created_at: string
}

export interface MonthlyCohortRow {
  /** Store-local month, YYYY-MM. */
  month: string
  /** Customers whose first website order was in this month. */
  newCustomers: number
  /** Average spend of those customers in their first 30 days. */
  avgFirst30DaysCents: number
  /** % of those customers who ordered again within 30 days of their first. */
  repeatWithin30DaysPct: number
  /** All orders placed in this month (any customer). */
  ordersInMonth: number
  /** % of this month's orders placed by a customer who'd ordered before. */
  returningOrderSharePct: number
  /** False while some of this month's customers haven't had 30 days yet. */
  complete: boolean
}

/**
 * Groups customers by the month of their first order and scores each group
 * on the same fixed 30-day window, so older months don't look better just
 * because their customers have had longer to buy again.
 */
export function computeMonthlyCohorts(
  orders: CohortOrder[],
  now: Date = new Date(),
): MonthlyCohortRow[] {
  const byCustomer = new Map<string, { at: number; cents: number }[]>()
  for (const o of orders) {
    const list = byCustomer.get(o.customer_id) ?? []
    list.push({ at: new Date(o.created_at).getTime(), cents: o.total_cents })
    byCustomer.set(o.customer_id, list)
  }

  interface Acc {
    newCustomers: number
    first30Cents: number
    repeaters: number
    ordersInMonth: number
    returningOrders: number
    latestFirstAt: number
  }
  const months = new Map<string, Acc>()
  const acc = (month: string): Acc => {
    let a = months.get(month)
    if (!a) {
      a = {
        newCustomers: 0,
        first30Cents: 0,
        repeaters: 0,
        ordersInMonth: 0,
        returningOrders: 0,
        latestFirstAt: 0,
      }
      months.set(month, a)
    }
    return a
  }

  for (const list of byCustomer.values()) {
    list.sort((a, b) => a.at - b.at)
    const firstAt = list[0].at
    const windowEnd = firstAt + COHORT_WINDOW_DAYS * DAY_MS
    const cohort = acc(storeLocalMonthKey(new Date(firstAt).toISOString()))
    cohort.newCustomers += 1
    cohort.latestFirstAt = Math.max(cohort.latestFirstAt, firstAt)

    let inWindow = 0
    list.forEach((order, i) => {
      if (order.at < windowEnd) {
        cohort.first30Cents += order.cents
        inWindow += 1
      }
      const m = acc(storeLocalMonthKey(new Date(order.at).toISOString()))
      m.ordersInMonth += 1
      if (i > 0) m.returningOrders += 1
    })
    if (inWindow >= 2) cohort.repeaters += 1
  }

  return Array.from(months.entries())
    .filter(([, a]) => a.newCustomers > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, a]) => ({
      month,
      newCustomers: a.newCustomers,
      avgFirst30DaysCents: Math.round(a.first30Cents / a.newCustomers),
      repeatWithin30DaysPct: (a.repeaters / a.newCustomers) * 100,
      ordersInMonth: a.ordersInMonth,
      returningOrderSharePct:
        a.ordersInMonth === 0 ? 0 : (a.returningOrders / a.ordersInMonth) * 100,
      complete: a.latestFirstAt + COHORT_WINDOW_DAYS * DAY_MS <= now.getTime(),
    }))
}
