// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  render,
  fireEvent,
  cleanup,
  waitFor,
  screen,
} from '@testing-library/react'
import type { ReturnedParcel } from '#/lib/admin/returned-items'

const getReturnedItems = vi.fn()
const setReturnedParcelCheck = vi.fn()

vi.mock('#/server/admin/returned-items', () => ({
  getReturnedItems: (...args: unknown[]) => getReturnedItems(...args),
  setReturnedParcelCheck: (...args: unknown[]) =>
    setReturnedParcelCheck(...args),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => (
    <a href="#">{children}</a>
  ),
}))

const { ReturnedItemsTab } = await import('./ReturnedItemsTab')

function parcel(
  key: string,
  overrides: Partial<ReturnedParcel> = {},
): ReturnedParcel {
  return {
    key: `rts:${key}`,
    orderId: key,
    orderNumber: `SP-${key}`,
    kind: 'rts',
    source: 'storefront',
    customerName: 'J*** D***',
    items: [{ name: 'Box Tee', variant: 'L', quantity: 1, missingQuantity: 0 }],
    trackingNumber: 'JT0001',
    carrier: 'J&T',
    reason: 'Failed delivery',
    returnedAt: '2026-12-26T02:00:00.000Z',
    dateKey: '2026-12-26',
    valueCents: 120000,
    check: null,
    ...overrides,
  }
}

beforeEach(() => {
  getReturnedItems.mockReset()
  setReturnedParcelCheck.mockReset()
})
afterEach(cleanup)

describe('ReturnedItemsTab', () => {
  it('shows totals and saves a Received tick', async () => {
    getReturnedItems.mockResolvedValue({
      from: '2026-12-26',
      to: '2026-12-26',
      checksAvailable: true,
      parcels: [
        parcel('1'),
        parcel('2', {
          kind: 'buyer_return',
          key: 'buyer_return:2',
          source: 'tiktok_shop',
          check: {
            outcome: 'received',
            note: null,
            checkedAt: '2026-12-26T03:00:00Z',
            checkedByName: 'Ana',
          },
        }),
      ],
    })
    setReturnedParcelCheck.mockResolvedValue({
      outcome: 'received',
      note: null,
      checkedAt: '2026-12-26T04:00:00Z',
      checkedByName: 'Ben',
    })

    render(<ReturnedItemsTab channel={undefined} />)
    await screen.findByText('SP-1')
    expect(screen.getByText('Still missing').nextSibling?.textContent).toBe('1')

    fireEvent.click(screen.getByLabelText('Received SP-1'))
    await waitFor(() =>
      expect(setReturnedParcelCheck).toHaveBeenCalledWith({
        data: { orderId: '1', kind: 'rts', outcome: 'received' },
      }),
    )
    await screen.findByText(/Received by Ben/)
    expect(screen.getByText('Still missing').nextSibling?.textContent).toBe('0')
  })

  it('reverts the tick when saving fails', async () => {
    getReturnedItems.mockResolvedValue({
      from: '2026-12-26',
      to: '2026-12-26',
      checksAvailable: true,
      parcels: [parcel('1')],
    })
    setReturnedParcelCheck.mockRejectedValue(new Error('Forbidden'))

    render(<ReturnedItemsTab channel={undefined} />)
    const box = await screen.findByLabelText<HTMLInputElement>('Received SP-1')
    fireEvent.click(box)
    await screen.findByText('Forbidden')
    expect(box.checked).toBe(false)
  })

  it('filters to missing and by the page channel', async () => {
    getReturnedItems.mockResolvedValue({
      from: '2026-12-26',
      to: '2026-12-26',
      checksAvailable: true,
      parcels: [
        parcel('1'),
        parcel('2', {
          check: {
            outcome: 'received',
            note: null,
            checkedAt: null,
            checkedByName: null,
          },
        }),
        parcel('3', { source: 'shopee' }),
      ],
    })

    render(<ReturnedItemsTab channel="storefront" />)
    await screen.findByText('SP-1')
    expect(screen.queryByText('SP-3')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^Missing \d/ }))
    expect(screen.getByText('SP-1')).toBeTruthy()
    expect(screen.queryByText('SP-2')).toBeNull()
  })

  it('disables ticking until the migration is applied', async () => {
    getReturnedItems.mockResolvedValue({
      from: '2026-12-26',
      to: '2026-12-26',
      checksAvailable: false,
      parcels: [parcel('1')],
    })
    render(<ReturnedItemsTab channel={undefined} />)
    const box = await screen.findByLabelText<HTMLInputElement>('Received SP-1')
    expect(box.disabled).toBe(true)
    expect(screen.getByText(/migration 0159/)).toBeTruthy()
  })
  it('hides the previous day while another day loads', async () => {
    getReturnedItems.mockResolvedValueOnce({
      from: '2026-12-26',
      to: '2026-12-26',
      checksAvailable: true,
      parcels: [parcel('1')],
    })
    getReturnedItems.mockReturnValueOnce(new Promise(() => {}))

    render(<ReturnedItemsTab channel={undefined} />)
    await screen.findByText('SP-1')
    fireEvent.click(screen.getByLabelText('Previous day'))
    await screen.findByText('Loading parcels…')
    expect(screen.queryByText('SP-1')).toBeNull()
  })
  it('searches and filters by return type', async () => {
    getReturnedItems.mockResolvedValue({
      from: '2026-12-26',
      to: '2026-12-26',
      checksAvailable: true,
      parcels: [
        parcel('1', { trackingNumber: 'JT111' }),
        parcel('2', {
          key: 'buyer_return:2',
          kind: 'buyer_return',
          trackingNumber: 'JT222',
        }),
      ],
    })
    render(<ReturnedItemsTab channel={undefined} />)
    await screen.findByText('SP-1')

    fireEvent.click(screen.getByRole('button', { name: /^Buyer return/ }))
    expect(screen.queryByText('SP-1')).toBeNull()
    expect(screen.getByText('SP-2')).toBeTruthy()
    expect(screen.getByText('Expected today').nextSibling?.textContent).toBe(
      '1',
    )

    fireEvent.click(screen.getByRole('button', { name: /^All types/ }))
    fireEvent.change(screen.getByLabelText('Search returned parcels'), {
      target: { value: 'jt111' },
    })
    expect(screen.getByText('SP-1')).toBeTruthy()
    expect(screen.queryByText('SP-2')).toBeNull()
    // Search narrows the list, not the day's totals.
    expect(screen.getByText('Expected today').nextSibling?.textContent).toBe(
      '2',
    )

    fireEvent.change(screen.getByLabelText('Search returned parcels'), {
      target: { value: 'nothing-like-this' },
    })
    expect(screen.getByText(/No parcels match/)).toBeTruthy()
  })
})
