// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { GiftCardPayment } from './GiftCardPayment'

const php = (cents: number) =>
  `₱${(cents / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`

function setup(overrides: Partial<Parameters<typeof GiftCardPayment>[0]> = {}) {
  const props = {
    input: '',
    onInputChange: vi.fn(),
    card: null,
    checking: false,
    error: null,
    onCheck: vi.fn(),
    onRemove: vi.fn(),
    totalCents: 180_000,
    remainderMethod: 'cod' as const,
    onRemainderMethodChange: vi.fn(),
    codDisabledReason: null,
    onlineLabel: 'Pay Online',
    formatPrice: php,
    ...overrides,
  }
  render(<GiftCardPayment {...props} />)
  return props
}

const card = { code: 'AAAABBBBCCCC8NPA', last4: '8NPA', balanceCents: 200_000 }

afterEach(cleanup)

describe('GiftCardPayment', () => {
  it('asks for the card number and applies on Enter', () => {
    const props = setup({ input: 'abcd' })
    fireEvent.keyDown(screen.getByPlaceholderText('Gift card number'), {
      key: 'Enter',
    })
    expect(props.onCheck).toHaveBeenCalled()
  })

  it('₱2,000 card on ₱1,800: covers everything, says no change, no remainder choice', () => {
    setup({ card })
    expect(screen.getByText(/Covers your whole order/)).toBeTruthy()
    expect(screen.getByText(/No change is given/).textContent).toContain(
      '₱200.00',
    )
    expect(screen.queryByText(/Pay the remaining/)).toBeNull()
  })

  it('₱2,000 card on ₱2,500: asks how to pay the remaining ₱500', () => {
    const props = setup({ card, totalCents: 250_000 })
    expect(screen.getByText(/Pay the remaining/).textContent).toContain(
      '₱500.00',
    )
    fireEvent.click(screen.getByLabelText('Pay Online'))
    expect(props.onRemainderMethodChange).toHaveBeenCalledWith('online')
  })

  it('COD for the remainder is disabled when COD is not allowed', () => {
    setup({
      card,
      totalCents: 250_000,
      remainderMethod: 'online',
      codDisabledReason: 'Not available for Lalamove delivery',
    })
    const cod = screen.getByLabelText<HTMLInputElement>(/Cash on Delivery/)
    expect(cod.disabled).toBe(true)
  })

  it('shows errors and lets the customer remove the card', () => {
    const props = setup({
      card,
      error: 'This gift card can no longer be used.',
    })
    expect(
      screen.getByText('This gift card can no longer be used.'),
    ).toBeTruthy()
    fireEvent.click(screen.getByText('Remove'))
    expect(props.onRemove).toHaveBeenCalled()
  })
})
