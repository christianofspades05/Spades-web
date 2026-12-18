import { describe, expect, it } from 'vitest'
import {
  missingItemLabel,
  normalizeCarrier,
  restockableQuantity,
} from './missing-items'

describe('normalizeCarrier', () => {
  it('groups J&T spellings', () => {
    for (const c of [
      'J&T',
      'J&T Express',
      'J&T EXPRESS',
      'jnt',
      'J&T Courier',
    ]) {
      expect(normalizeCarrier(c)).toBe('J&T')
    }
  })
  it('groups SPX spellings', () => {
    expect(normalizeCarrier('SPX Express')).toBe('SPX')
    expect(normalizeCarrier('SPX')).toBe('SPX')
  })
  it('falls back to Lalamove by shipping method, else Unknown', () => {
    expect(normalizeCarrier(null, 'lalamove')).toBe('Lalamove')
    expect(normalizeCarrier('  ', 'standard')).toBe('Unknown')
  })
  it('keeps other carriers as typed', () => {
    expect(normalizeCarrier('Standard Local')).toBe('Standard Local')
  })
})

describe('missingItemLabel', () => {
  it('shows the reported state', () => {
    expect(missingItemLabel(1, true)).toBe('Missing: 1 · Reported')
    expect(missingItemLabel(2, false)).toBe('Missing: 2 · Not reported yet')
  })
})

describe('restockableQuantity', () => {
  it('excludes missing units and never goes negative', () => {
    expect(restockableQuantity(3, undefined)).toBe(3)
    expect(restockableQuantity(3, 1)).toBe(2)
    expect(restockableQuantity(1, 5)).toBe(0)
  })
})
