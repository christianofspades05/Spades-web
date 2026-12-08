import { describe, expect, it } from 'vitest'
import { publicWinnerName } from './winner-name'

describe('publicWinnerName', () => {
  it('shows first name and last initial', () => {
    expect(publicWinnerName('Juan Dela Cruz')).toBe('Juan C.')
    expect(publicWinnerName('  maria   santos ')).toBe('Maria S.')
  })
  it('keeps a single name as is (capitalised)', () => {
    expect(publicWinnerName('KYLE')).toBe('Kyle')
  })
  it('never returns an empty string', () => {
    expect(publicWinnerName('   ')).toBe('Winner')
  })
})
