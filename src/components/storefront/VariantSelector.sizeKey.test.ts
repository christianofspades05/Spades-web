import { describe, expect, it } from 'vitest'
import { sizeKey } from './VariantSelector'

describe('sizeKey', () => {
  it('treats XXL/2XL and case/spacing variants as the same size', () => {
    expect(sizeKey('XXL')).toBe(sizeKey('2XL'))
    expect(sizeKey('xxxl')).toBe('3XL')
    expect(sizeKey(' l ')).toBe('L')
    expect(sizeKey('XL')).toBe('XL')
  })
})
