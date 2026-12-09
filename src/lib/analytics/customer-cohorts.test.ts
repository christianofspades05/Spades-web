import { describe, expect, it } from 'vitest'
import { computeMonthlyCohorts } from './customer-cohorts'

describe('computeMonthlyCohorts', () => {
  it('scores each first-order month on a 30-day window', () => {
    const rows = computeMonthlyCohorts(
      [
        // a: Aug, reorders in 10 days and again in Sep (outside 30 days)
        {
          customer_id: 'a',
          total_cents: 1000,
          created_at: '2026-08-05T04:00:00Z',
        },
        {
          customer_id: 'a',
          total_cents: 500,
          created_at: '2026-08-15T04:00:00Z',
        },
        {
          customer_id: 'a',
          total_cents: 700,
          created_at: '2026-09-20T04:00:00Z',
        },
        // b: Aug, one order
        {
          customer_id: 'b',
          total_cents: 2000,
          created_at: '2026-08-10T04:00:00Z',
        },
        // c: Sep, one order
        {
          customer_id: 'c',
          total_cents: 900,
          created_at: '2026-09-02T04:00:00Z',
        },
      ],
      new Date('2026-09-10T00:00:00Z'),
    )

    expect(rows.map((r) => r.month)).toEqual(['2026-08', '2026-09'])
    const [aug, sep] = rows
    expect(aug.newCustomers).toBe(2)
    expect(aug.avgFirst30DaysCents).toBe(1750) // (1500 + 2000) / 2
    expect(aug.repeatWithin30DaysPct).toBe(50)
    expect(aug.ordersInMonth).toBe(3)
    expect(aug.returningOrderSharePct).toBeCloseTo(100 / 3)
    expect(aug.complete).toBe(true)

    expect(sep.newCustomers).toBe(1)
    expect(sep.ordersInMonth).toBe(2)
    expect(sep.returningOrderSharePct).toBe(50)
    expect(sep.complete).toBe(false)
  })

  it('uses Manila time for the month', () => {
    // 2026-08-31 17:00 UTC is Sep 1, 01:00 in Manila
    const [row] = computeMonthlyCohorts([
      {
        customer_id: 'a',
        total_cents: 100,
        created_at: '2026-08-31T17:00:00Z',
      },
    ])
    expect(row.month).toBe('2026-09')
  })
})
