import { expect, it } from 'vitest'
import { liveSessionOf } from './live-sessions'

const at = (time: string, day = '11') => `2026-12-${day}T${time}:00+08:00`

it.each([
  ['05:00', '09:00', 'early'],
  ['04:05', '08:00', 'early'],
  ['08:14', '09:02', 'early'],
  ['09:40', '13:40', 'morning'],
  ['10:00', '14:01', 'morning'],
  ['13:00', '13:45', 'morning'],
  ['14:03', '17:03', 'afternoon'],
  ['14:07', '18:07', 'afternoon'],
  ['15:00', '17:00', 'afternoon'],
  ['15:00', '18:00', 'afternoon'],
  ['17:40', '22:00', 'evening'],
  ['18:00', '22:01', 'evening'],
  ['19:30', '22:00', 'evening'],
])('%s to %s is the %s session', (start, end, session) => {
  expect(liveSessionOf(at(start), at(end))).toBe(session)
})

it('handles LIVEs that run past midnight or start after it', () => {
  expect(liveSessionOf(at('22:00'), at('02:00', '12'))).toBe('late')
  expect(liveSessionOf(at('23:34'), at('02:01', '12'))).toBe('late')
  expect(liveSessionOf(at('00:57'), at('02:00'))).toBe('late')
  // 2 hours in the evening session, 4 in the late one.
  expect(liveSessionOf(at('20:00'), at('02:00', '12'))).toBe('late')
})

it('goes by the start time when there is no end yet, at any hour', () => {
  expect(liveSessionOf(at('18:00'), null)).toBe('evening')
  for (let h = 0; h < 24; h++) {
    const start = at(`${String(h).padStart(2, '0')}:00`)
    expect(liveSessionOf(start, null)).toBeTruthy()
  }
  expect(liveSessionOf(at('02:30'), null)).toBe('late')
})
