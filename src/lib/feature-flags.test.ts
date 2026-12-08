import { describe, expect, it } from 'vitest'
import { GO_LIVE_MS, flagsAt, parsePreviewParam } from './feature-flags'

describe('feature flags', () => {
  it('are all off before Dec 17 2026 (Manila)', () => {
    expect(flagsAt(GO_LIVE_MS - 1)).toEqual({
      ff_checkout_stepper: false,
      ff_promo_link: false,
      ff_bottom_nav: false,
    })
  })

  it('are all on from Dec 17 2026 00:00 Manila', () => {
    expect(GO_LIVE_MS).toBe(Date.parse('2026-12-17T00:00:00+08:00'))
    expect(Object.values(flagsAt(GO_LIVE_MS)).every(Boolean)).toBe(true)
  })

  it('preview turns on only the named flags', () => {
    const flags = flagsAt(GO_LIVE_MS - 1, ['promo_link'])
    expect(flags.ff_promo_link).toBe(true)
    expect(flags.ff_bottom_nav).toBe(false)
    expect(Object.values(flagsAt(0, ['all'])).every(Boolean)).toBe(true)
  })

  it('parses ?ff=', () => {
    expect(parsePreviewParam(null)).toBeNull()
    expect(parsePreviewParam('off')).toEqual([])
    expect(parsePreviewParam('Checkout_Stepper, bottom_nav')).toEqual([
      'checkout_stepper',
      'bottom_nav',
    ])
  })
})
