import { expect, it } from 'vitest'
import { lateText, liveTimeText } from './format'

it('says when the LIVE really ran and for how long', () => {
  const startedAt = '2026-12-16T19:08:39+08:00'
  expect(
    liveTimeText({ startedAt, endedAt: '2026-12-16T22:00:02+08:00' }),
  ).toMatch(/^7:08.PM – 10:00.PM \(2h 51m\)$/)
  expect(liveTimeText({ startedAt, endedAt: null })).toMatch(/– now$/)
})

it('only calls out lateness that costs pay', () => {
  const late = (
    lateMinutes: number,
    hoursEdited = false,
    date = '2026-12-16',
  ) => lateText({ lateMinutes, hoursEdited, date })
  expect(late(0)).toBeNull()
  expect(late(10, false, '2026-12-15')).toBeNull()
  expect(late(10)).toBe('10m late, −10m pay')
  expect(late(11)).toBe('11m late, −1h pay')
  expect(late(99)).toBe('1h 39m late, −2h pay')
  expect(late(99, true)).toBe('1h 39m late')
})
