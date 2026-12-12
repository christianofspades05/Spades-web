import { describe, expect, it } from 'vitest'
import {
  availableSizeTokens,
  hasAvailableSize,
  parseListingSizes,
  sizesFromVariants,
  summarizeCardSizes,
} from './card-sizes'
import type { ListingSize } from './card-sizes'

const size = (
  s: string,
  available: boolean,
  extra: Partial<ListingSize> = {},
): ListingSize => ({
  size: s,
  available,
  low: false,
  left: null,
  preorder: false,
  ...extra,
})

const variant = (
  s: string | null,
  qty: number[],
  extra: Partial<{
    is_active: boolean
    is_pre_order: boolean
    pre_order_available: number
  }> = {},
) => ({
  size: s,
  is_active: true,
  is_pre_order: false,
  pre_order_available: 0,
  inventory: qty.map((q) => ({ quantity_available: q })),
  ...extra,
})

describe('sizesFromVariants', () => {
  it('sums stock across locations and colors, normalizes and sorts sizes', () => {
    const sizes = sizesFromVariants([
      variant('XXL', [0]),
      variant('m', [1, 1]),
      variant('M', [3]), // second color
      variant('S', [2]),
      variant('XXXL', [0], { is_pre_order: true, pre_order_available: 5 }),
      variant('L', [9], { is_active: false }),
      variant(null, [4]),
    ])
    expect(sizes).toEqual([
      size('S', true, { low: true, left: 2 }),
      size('M', true),
      size('2XL', false),
      size('3XL', true, { preorder: true }),
    ])
  })
})

describe('parseListingSizes', () => {
  it('accepts the view jsonb and drops junk', () => {
    expect(
      parseListingSizes([
        {
          size: 'xl',
          available: true,
          low: false,
          left: null,
          preorder: false,
        },
        { size: 'S', available: false },
        'nope',
        { available: true },
      ]),
    ).toEqual([size('S', false), size('XL', true)])
    expect(parseListingSizes(undefined)).toEqual([])
  })
})

describe('summarizeCardSizes', () => {
  it('lists every size, sold-out ones included (crossed out on the card)', () => {
    const summary = summarizeCardSizes([
      size('S', false),
      size('M', true),
      size('L', true),
      size('XL', false),
      size('2XL', true),
    ])!
    expect(summary.sizes.map((s) => [s.size, s.available])).toEqual([
      ['S', false],
      ['M', true],
      ['L', true],
      ['XL', false],
      ['2XL', true],
    ])
    expect(summary.fewLeft).toBe(false)
  })

  it('says "Few sizes left" when only 1–2 of several remain', () => {
    const summary = summarizeCardSizes([
      size('S', false),
      size('M', false),
      size('L', true),
      size('XL', true),
    ])!
    expect(summary.fewLeft).toBe(true)
  })

  it('shows every size as a pill when all are available', () => {
    const summary = summarizeCardSizes(
      ['S', 'M', 'L', 'XL', '2XL', '3XL'].map((s) => size(s, true)),
    )!
    expect(summary.sizes).toHaveLength(6)
    expect(summary.fewLeft).toBe(false)
  })

  it('picks at most one low-stock line, the scarcest', () => {
    const summary = summarizeCardSizes([
      size('S', true, { low: true, left: 2 }),
      size('M', true, { low: true, left: 1 }),
      size('L', true),
      size('XL', false),
    ])!
    expect(summary.lowStock).toEqual({ size: 'M', left: 1 })
  })

  it('returns null for sold-out or sizeless products', () => {
    expect(summarizeCardSizes([size('S', false)])).toBeNull()
    expect(summarizeCardSizes([])).toBeNull()
  })
})

describe('filter helpers', () => {
  it('lists available sizes as CSS tokens and checks a size', () => {
    const sizes = [size('S', false), size('L', true), size('2XL', true)]
    expect(availableSizeTokens(sizes)).toBe('L 2XL')
    expect(hasAvailableSize(sizes, 'xxl')).toBe(true)
    expect(hasAvailableSize(sizes, 'S')).toBe(false)
  })
})
