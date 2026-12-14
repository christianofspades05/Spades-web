import { describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => options,
}))

const { secondPurchaseDelayDays } = await import('./second-purchase')

describe('secondPurchaseDelayDays', () => {
  it('waits 7 days for Metro Manila and Luzon', () => {
    expect(
      secondPurchaseDelayDays({ region: 'NATIONAL CAPITAL REGION (NCR)' }),
    ).toBe(7)
    expect(
      secondPurchaseDelayDays({ region: 'REGION IV-A (CALABARZON)' }),
    ).toBe(7)
  })

  it('waits 14 days for Visayas, Mindanao and abroad', () => {
    expect(
      secondPurchaseDelayDays({ region: 'REGION VII (CENTRAL VISAYAS)' }),
    ).toBe(14)
    expect(
      secondPurchaseDelayDays({ region: 'REGION XI (DAVAO REGION)' }),
    ).toBe(14)
    expect(secondPurchaseDelayDays({ country: 'SG', region: '' })).toBe(14)
  })
})
