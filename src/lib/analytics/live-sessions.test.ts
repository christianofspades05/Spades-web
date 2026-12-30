import { expect, it } from 'vitest'
import { formatHour, placeLive } from './live-sessions'

const at = (time: string, day = '11') => `2026-12-${day}T${time}:00+08:00`
const session = (start: string, end: string | null) =>
  placeLive(start, end).session

it.each([
  ['05:00', '09:00', 'early'],
  ['08:14', '09:02', 'early'],
  ['09:40', '13:40', 'morning'],
  ['10:00', '14:01', 'morning'],
  ['10:02', '14:22', 'morning'],
  ['14:03', '17:03', 'afternoon'],
  ['14:07', '18:07', 'afternoon'],
  ['15:00', '17:00', 'afternoon'],
  ['15:00', '18:00', 'afternoon'],
  ['17:40', '22:00', 'evening'],
  ['18:00', '22:01', 'evening'],
  ['19:30', '22:00', 'evening'],
])('%s to %s is the %s session', (start, end, expected) => {
  expect(session(at(start), at(end))).toBe(expected)
})

it('is custom when it runs well outside a session', () => {
  expect(session(at('20:00'), at('02:00', '12'))).toBe('custom')
  expect(session(at('18:18'), at('00:00', '12'))).toBe('custom')
  expect(session(at('18:16'), at('23:00'))).toBe('custom')
  expect(session(at('04:05'), at('08:00'))).toBe('custom')
})

it('keeps the late session on the day it started, even after midnight', () => {
  expect(placeLive(at('22:00'), at('02:00', '12'))).toMatchObject({
    session: 'late',
    date: '2026-12-11',
  })
  expect(placeLive(at('00:57', '12'), at('02:00', '12'))).toMatchObject({
    session: 'late',
    date: '2026-12-11',
  })
  expect(placeLive(at('05:00', '12'), at('09:00', '12')).date).toBe(
    '2026-12-12',
  )
})

it('picks the nearest afternoon schedule', () => {
  const schedule = (s: string, e: string) => placeLive(at(s), at(e)).schedule
  expect(schedule('14:03', '17:03')).toEqual({ start: 14, end: 17 })
  expect(schedule('14:57', '18:01')).toEqual({ start: 15, end: 18 })
})

it('goes by the start time when there is no end yet', () => {
  expect(session(at('18:00'), null)).toBe('evening')
  expect(session(at('02:30'), null)).toBe('late')
})

it('formats hours', () => {
  expect([20, 26, 24, 12, 25.5].map(formatHour)).toEqual([
    '8 PM',
    '2 AM',
    '12 AM',
    '12 PM',
    '1:30 AM',
  ])
})
