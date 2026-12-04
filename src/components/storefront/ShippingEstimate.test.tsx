// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  CartShippingLine,
  FreeShippingBar,
  ProductShippingLine,
} from './ShippingEstimate'
import { getShippingQuote } from '#/lib/checkout/shipping-quote'

vi.mock('#/lib/currency/CurrencyContext', () => ({
  useCurrency: () => ({
    currency: 'PHP',
    browsingCountry: 'PH',
    formatPrice: (c: number) => `₱${(c / 100).toFixed(2)}`,
  }),
}))
vi.mock('#/lib/analytics/storefront-event', () => ({
  trackStorefrontEvent: vi.fn(),
}))

afterEach(() => {
  cleanup()
  document.cookie = 'spades_ship_region=; path=/; max-age=0'
})

describe('ProductShippingLine', () => {
  it('shows the generic line, then the exact fee after picking Visayas', () => {
    render(
      <ProductShippingLine productId="p1" path="/products/x" brand="spades" />,
    )
    expect(document.body.textContent).toContain(
      'Shipping ₱60 Metro Manila · ₱80–100 provincial',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Set region' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Visayas' }))
    expect(document.body.textContent).toContain('Shipping to Visayas: ₱95')
    expect(document.cookie).toContain('spades_ship_region=visayas')
  })

  it('uses a region saved by an earlier checkout, province included', async () => {
    document.cookie = 'spades_ship_region=visayas|Cebu; path=/'
    await act(async () => {
      render(
        <ProductShippingLine
          productId="p1"
          path="/products/x"
          brand="spades"
        />,
      )
    })
    expect(document.body.textContent).toContain(
      'Shipping to Cebu (Visayas): ₱95',
    )
  })
})

describe('CartShippingLine', () => {
  it('unknown region shows the range, set at checkout', () => {
    render(
      <CartShippingLine
        quote={getShippingQuote({ subtotalCents: 100_000 })}
        region={null}
        onPick={() => {}}
      />,
    )
    expect(document.body.textContent).toContain('₱60–100, set at checkout')
  })

  it('known region shows the fee', () => {
    render(
      <CartShippingLine
        quote={getShippingQuote({
          region: { zone: 'visayas' },
          subtotalCents: 100_000,
        })}
        region={{ zone: 'visayas' }}
        onPick={() => {}}
      />,
    )
    expect(document.body.textContent).toContain('₱95')
  })
})

describe('FreeShippingBar', () => {
  it('shows what is left until ₱2,000', () => {
    render(
      <FreeShippingBar quote={getShippingQuote({ subtotalCents: 150_000 })} />,
    )
    expect(document.body.textContent).toContain(
      'Add ₱500 more for free shipping',
    )
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe(
      '75',
    )
  })

  it('celebrates once free', () => {
    render(
      <FreeShippingBar quote={getShippingQuote({ subtotalCents: 200_000 })} />,
    )
    expect(document.body.textContent).toContain('free shipping!')
  })
})
