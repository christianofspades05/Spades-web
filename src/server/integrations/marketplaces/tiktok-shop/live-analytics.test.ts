import { expect, it } from 'vitest'
import { toLiveProducts, toLiveRow, toTimeline } from './live-analytics'

const php = (amount: string) => ({ amount, currency: 'PHP' })

it('turns a LIVE into a row, with money in cents', () => {
  const row = toLiveRow({
    id: '1',
    title: 'Sale',
    username: 'spades',
    start_time: '1797001362',
    end_time: '1797012051',
    sales_performance: { gmv: php('161259.86'), sku_orders: 209 },
    interaction_performance: { viewers: 9178, avg_viewing_duration: '63' },
  })
  expect(row).toMatchObject({
    gmv_cents: 16125986,
    orders: 209,
    viewers: 9178,
    avg_view_seconds: 63,
    likes: 0,
  })
  expect(row.started_at).toBe(new Date(1797001362000).toISOString())
})

it('has no end time while a LIVE has none, and refuses other currencies', () => {
  expect(toLiveRow({ id: '1', start_time: '100' }).ended_at).toBeNull()
  expect(() =>
    toLiveRow({
      id: '1',
      start_time: '100',
      sales_performance: { gmv: { amount: '5', currency: 'USD' } },
    }),
  ).toThrow('Expected PHP')
})

it('drops minutes after the LIVE ended', () => {
  const start = new Date(1_000_000 * 1000).toISOString()
  const end = new Date((1_000_000 + 120) * 1000).toISOString()
  const timeline = toTimeline(
    [
      { start_time: 1_000_120, sales: { gmv: php('9') } },
      { start_time: 1_000_060, sales: { gmv: php('5.50') } },
      { start_time: 1_000_000, traffic: { viewers: 3 } },
    ],
    start,
    end,
  )
  expect(timeline.map((m) => [m.minute, m.gmvCents, m.viewers])).toEqual([
    [0, 0, 3],
    [1, 550, 0],
  ])
})

it('keeps clicked or sold products, best sellers first', () => {
  const products = toLiveProducts([
    { id: 'ignored', name: 'Never clicked' },
    { id: 'clicked', traffic: { produt_clicks: 4 } },
    { id: 'sold', sales: { direct_gmv: php('10'), items_sold: 1 } },
  ])
  expect(products.map((p) => p.id)).toEqual(['sold', 'clicked'])
  expect(products[1].clicks).toBe(4)
})
