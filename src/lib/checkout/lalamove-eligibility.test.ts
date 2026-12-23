import { describe, expect, it } from 'vitest'
import {
  LALAMOVE_PAUSE_REASON,
  isLalamoveAvailableToday,
  lalamoveUnavailableReason,
} from './lalamove-eligibility'

describe('Lalamove holiday pause', () => {
  it('is unavailable with the pause reason before Dec 26 (Manila)', () => {
    const now = new Date('2026-12-25T15:59:00Z') // Dec 25 11:59PM Manila, Fri
    expect(isLalamoveAvailableToday(now)).toBe(false)
    expect(lalamoveUnavailableReason(now)).toBe(LALAMOVE_PAUSE_REASON)
  })

  it('resumes on Dec 26 (Manila)', () => {
    const now = new Date('2026-12-26T03:00:00Z') // Sat Dec 26 11AM Manila
    expect(isLalamoveAvailableToday(now)).toBe(true)
  })
})
