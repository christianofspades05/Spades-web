// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  render,
  cleanup,
  screen,
  fireEvent,
  waitFor,
} from '@testing-library/react'
import type { MissingItemsAnalytics } from '#/server/admin/missing-items'

const getMissingItemsAnalytics = vi.fn()
const listPendingRestockOrders = vi.fn()
const setMissingItemReported = vi.fn()

vi.mock('#/server/admin/missing-items', () => ({
  getMissingItemsAnalytics: (...a: unknown[]) => getMissingItemsAnalytics(...a),
  listPendingRestockOrders: (...a: unknown[]) => listPendingRestockOrders(...a),
  setMissingItemReported: (...a: unknown[]) => setMissingItemReported(...a),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => (
    <a href="#">{children}</a>
  ),
}))
vi.mock('#/components/admin/DateRangePicker', () => ({
  DateRangePicker: () => null,
}))

const { MissingItemsTab } = await import('./MissingItemsTab')

const analytics: MissingItemsAnalytics = {
  summary: {
    units: 2,
    valueCents: 300000,
    orders: 2,
    reportedLines: 0,
    notReportedLines: 1,
    reportedUnits: 0,
    notReportedUnits: 1,
    missingUnits: 1,
    missingValueCents: 184500,
    missingOrders: 1,
    differentUnits: 1,
    differentValueCents: 115500,
    differentOrders: 1,
  },
  byChannel: [
    {
      key: 'tiktok_shop',
      units: 2,
      differentUnits: 1,
      valueCents: 300000,
      orders: 2,
    },
  ],
  byCourier: [],
  orders: [
    {
      orderId: 'o1',
      orderNumber: 'SPD-1',
      source: 'tiktok_shop',
      status: 'shipped',
      cancellationReason: null,
      courier: 'J&T',
      recordedAt: '2026-12-30T07:00:00Z',
      units: 1,
      valueCents: 115500,
      allReported: true,
      hasMissing: false,
      hasDifferent: true,
      lines: [
        {
          id: 'c1',
          issue: 'different',
          orderItemId: 'i1',
          product: 'Varsity Ace Boxy Tee',
          variantLabel: 'L',
          quantityMissing: 1,
          unitPriceCents: 115500,
          note: 'Plain black tee',
          reported: false,
          reportedAt: null,
          reportedByName: null,
          checkedByName: 'Bry',
        },
      ],
    },
  ],
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('MissingItemsTab', () => {
  it('shows different-item returns with what came back', async () => {
    getMissingItemsAnalytics.mockResolvedValue(analytics)
    listPendingRestockOrders.mockResolvedValue([])
    const onSearchChange = vi.fn()
    render(
      <MissingItemsTab
        channel={undefined}
        search={{ range: 'last_30_days', reported: 'all', issue: 'all' }}
        onSearchChange={onSearchChange}
      />,
    )
    expect(await screen.findByText('SPD-1')).toBeTruthy()
    expect(screen.getByText('Different item: 1')).toBeTruthy()
    expect(screen.getByText(/Came back instead:/).textContent).toContain(
      'Plain black tee',
    )
    // Different lines get reported to the courier / platform too.
    setMissingItemReported.mockResolvedValue({ ok: true })
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() =>
      expect(setMissingItemReported).toHaveBeenCalledWith({
        data: { id: 'c1', reported: true, issue: 'different' },
      }),
    )
    // Grouped under its channel.
    expect(screen.getByRole('region', { name: 'TikTok Shop' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Different item' }))
    expect(onSearchChange).toHaveBeenCalledWith({ issue: 'different' })
  })
})
