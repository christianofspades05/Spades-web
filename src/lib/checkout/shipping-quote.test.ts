import { describe, expect, it } from 'vitest'
import { shippingCostCents } from './shipping'
import {
  getShippingQuote,
  parseQuoteRegion,
  quoteRegionFromAddress,
  serializeQuoteRegion,
} from './shipping-quote'

describe('getShippingQuote', () => {
  it('unknown region: Metro Manila rate plus the provincial range, from the live table', () => {
    const quote = getShippingQuote({ subtotalCents: 0 })
    expect(quote.known).toBe(false)
    if (quote.known) return
    expect(quote.metroManilaCents).toBe(6_000)
    expect(quote.provincialMinCents).toBe(8_000)
    expect(quote.provincialMaxCents).toBe(10_000)
    expect(quote.minFeeCents).toBe(6_000)
    expect(quote.maxFeeCents).toBe(10_000)
    expect(quote.isFree).toBe(false)
    expect(quote.remainingForFreeCents).toBe(200_000)
  })

  it.each([
    ['metro_manila', 6_000],
    ['luzon', 8_000],
    ['visayas', 9_500],
    ['mindanao', 10_000],
  ] as const)('known zone %s quotes %i', (zone, fee) => {
    const quote = getShippingQuote({ region: { zone }, subtotalCents: 50_000 })
    expect(quote.known && quote.feeCents).toBe(fee)
  })

  it('applies province overrides (Palawan ₱95, Romblon ₱90, Mountain Province ₱90)', () => {
    const fee = (province: string) => {
      const q = getShippingQuote({
        region: { zone: 'luzon', province },
        subtotalCents: 0,
      })
      return q.known ? q.feeCents : null
    }
    expect(fee('Palawan')).toBe(9_500)
    expect(fee('Romblon')).toBe(9_000)
    expect(fee('Mountain Province')).toBe(9_000)
    expect(fee('Pampanga')).toBe(8_000)
  })

  it('is free at ₱2,000 and over, and reports how much is left below it', () => {
    const over = getShippingQuote({
      region: { zone: 'mindanao' },
      subtotalCents: 200_000,
    })
    expect(over.known && over.feeCents).toBe(0)
    expect(over.isFree).toBe(true)
    expect(over.remainingForFreeCents).toBeNull()

    const under = getShippingQuote({
      region: { zone: 'mindanao' },
      subtotalCents: 150_000,
    })
    expect(under.known && under.feeCents).toBe(10_000)
    expect(under.remainingForFreeCents).toBe(50_000)

    const unknownOver = getShippingQuote({ subtotalCents: 250_000 })
    expect(unknownOver.isFree).toBe(true)
  })

  it('a code that excludes free shipping keeps the fee and hides the progress', () => {
    const q = getShippingQuote({
      region: { zone: 'visayas' },
      subtotalCents: 300_000,
      excludeFreeShipping: true,
    })
    expect(q.known && q.feeCents).toBe(9_500)
    expect(q.remainingForFreeCents).toBeNull()
  })

  it('COD and online quote the same fee today', () => {
    const cod = getShippingQuote({
      region: { zone: 'visayas' },
      subtotalCents: 0,
      paymentMethod: 'cod',
    })
    const online = getShippingQuote({
      region: { zone: 'visayas' },
      subtotalCents: 0,
      paymentMethod: 'online',
    })
    expect(cod.known && cod.feeCents).toBe(online.known && online.feeCents)
    expect(cod.codSurchargeCents).toBe(0)
  })

  it('matches what checkout charges for the same address and subtotal', () => {
    const cases = [
      ['NATIONAL CAPITAL REGION (NCR)', 'Metro Manila', 120_000],
      ['REGION VII (CENTRAL VISAYAS)', 'Cebu', 99_000],
      ['MIMAROPA REGION', 'Palawan', 50_000],
      ['REGION XI (DAVAO REGION)', 'Davao del Sur', 210_000],
    ] as const
    for (const [region, province, subtotal] of cases) {
      const q = getShippingQuote({
        region: quoteRegionFromAddress(region, province),
        subtotalCents: subtotal,
      })
      expect(q.known && q.feeCents).toBe(
        shippingCostCents('PH', region, province, subtotal, 1, {}),
      )
    }
  })
})

describe('saved region cookie value', () => {
  it('round-trips zone and province', () => {
    const raw = serializeQuoteRegion({ zone: 'visayas', province: 'Cebu' })
    expect(parseQuoteRegion(raw)).toEqual({ zone: 'visayas', province: 'Cebu' })
    expect(parseQuoteRegion('luzon')).toEqual({
      zone: 'luzon',
      province: undefined,
    })
  })

  it('rejects junk', () => {
    expect(parseQuoteRegion('')).toBeNull()
    expect(parseQuoteRegion('mars')).toBeNull()
    expect(parseQuoteRegion(undefined)).toBeNull()
  })
})
