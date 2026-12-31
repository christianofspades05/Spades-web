import { expect, it } from 'vitest'
import { liveOrderSales, summarizeLiveSales } from './tiktok-live-sales'

const totals = {
  orders: 188,
  sales_cents: 14_705_800,
  cancelled_orders: 56,
  cancelled_cents: 4_932_000,
}

it('real sales are TikTok sales minus the cancelled orders', () => {
  expect(liveOrderSales('2026-12-11T15:02:42Z', 16_125_986, totals)).toEqual({
    realCents: 11_193_986,
    cancelledCents: 4_932_000,
    markedCents: 14_705_800,
    orders: 188,
    cancelledOrders: 56,
  })
})

it('is zero, not unknown, for a traceable LIVE that sold nothing', () => {
  expect(liveOrderSales('2026-12-11T15:02:42Z', 0, undefined)?.realCents).toBe(
    0,
  )
})

it('is unknown before TikTok tagged orders (store-time midnight)', () => {
  expect(liveOrderSales('2026-09-16T15:59:59Z', 16_125_986, totals)).toBeNull()
  expect(
    liveOrderSales('2026-09-16T16:00:00Z', 16_125_986, totals),
  ).not.toBeNull()
})

it('adds up LIVEs and reports what could not be traced', () => {
  const summary = summarizeLiveSales([
    {
      tiktokCents: 16_125_986,
      sales: liveOrderSales('2026-12-11T15:02:42Z', 16_125_986, totals),
    },
    { tiktokCents: 5_000, sales: null },
    { tiktokCents: 0, sales: null },
  ])
  expect(summary).toMatchObject({
    tiktokCents: 16_130_986,
    realCents: 11_193_986,
    untracedCents: 1_420_186,
    untraceableLives: 1,
  })
})

it('is never below zero while TikTok is still adding up a LIVE', () => {
  expect(
    liveOrderSales('2026-12-11T15:02:42Z', 1_000_000, totals)?.realCents,
  ).toBe(0)
})
