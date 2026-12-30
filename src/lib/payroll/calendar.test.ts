import { describe, expect, it } from 'vitest'
import { monthRange, monthWeeks, shiftMonth } from './calendar'

describe('pay calendar months', () => {
  it('finds the last day, leap years included', () => {
    expect(monthRange('2026-12').end).toBe('2026-12-31')
    expect(monthRange('2027-02').end).toBe('2027-02-28')
    expect(monthRange('2028-02').end).toBe('2028-02-29')
  })

  it('steps across years', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2027-01', -1)).toBe('2026-12')
  })

  it('puts each date under its weekday', () => {
    // Dec 1, 2026 is a Tuesday; Dec 31 a Thursday.
    const weeks = monthWeeks('2026-12')
    expect(weeks).toHaveLength(5)
    expect(weeks[0].slice(0, 3)).toEqual([null, null, '2026-12-01'])
    expect(weeks[4].slice(4)).toEqual(['2026-12-31', null, null])
    expect(weeks.every((w) => w.length === 7)).toBe(true)
    // Feb 2026 starts on Sunday and fills exactly four weeks.
    expect(monthWeeks('2026-02')).toHaveLength(4)
  })
})
