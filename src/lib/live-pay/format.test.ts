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
  const late = (lateMinutes: number, hoursEdited = false) =>
    lateText({ lateMinutes, hoursEdited })
  expect(late(10)).toBeNull()
  expect(late(11)).toBe('11m late, −1h pay')
  expect(late(99)).toBe('1h 39m late, −2h pay')
  expect(late(99, true)).toBe('1h 39m late')
})
