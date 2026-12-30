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
import { shiftDateKey } from '#/lib/admin/returned-items'
import { storeLocalDateKey } from '#/lib/utils/date-range'

const getReturnedItems = vi.fn()
const setReturnedParcelCheck = vi.fn()
const setReturnedItemCheck = vi.fn()
const scanReturnedParcel = vi.fn()

vi.mock('#/server/admin/returned-items', () => ({
  getReturnedItems: (...args: unknown[]) => getReturnedItems(...args),
  setReturnedParcelCheck: (...args: unknown[]) =>
    setReturnedParcelCheck(...args),
  setReturnedItemCheck: (...args: unknown[]) => setReturnedItemCheck(...args),
  scanReturnedParcel: (...args: unknown[]) => scanReturnedParcel(...args),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => (
    <a href="#">{children}</a>
  ),
}))

// The webcam recorder, with real state so the tab re-renders.
const recorderStart = vi.fn()
const recorderStop = vi.fn()
vi.mock('./UnboxingRecorder', async () => {
  const { useState } = await import('react')
  return {
    useUnboxingVideoSetting: () => [true, () => {}],
    formatDuration: (s: number) => `0:${String(s).padStart(2, '0')}`,
    UnboxingPanel: () => null,
    useUnboxingRecorder: () => {
      const [state, setState] = useState<{
        status: string
        target: { key: string } | null
      }>({ status: 'idle', target: null })
      return {
        ...state,
        elapsed: 0,
        error: null,
        hasPendingUpload: () => false,
        start: (target: { key: string }) => {
          recorderStart(target)
          setState({ status: 'recording', target })
          return Promise.resolve()
        },
        stop: () => {
          recorderStop()
          setState((prev) => ({ ...prev, status: 'saved' }))
          return Promise.resolve()
        },
        discard: () => {},
        dismiss: () => {},
        retryUpload: () => Promise.resolve(),
      }
    },
  }
})
vi.mock('#/server/admin/returned-parcel-videos', () => ({
  getReturnedParcelVideoUrl: vi.fn(),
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
    items: [
      {
        orderItemId: '11111111-1111-4111-8111-111111111111',
        name: 'Box Tee',
        variant: 'L',
        quantity: 2,
        missingQuantity: 0,
        check: null,
      },
    ],
    trackingNumber: 'JT0001',
    carrier: 'J&T',
    returnTrackingNumber: null,
    returnCarrier: null,
    reason: 'Failed delivery',
    returnedAt: '2026-12-26T02:00:00.000Z',
    dateKey: '2026-12-26',
    valueCents: 120000,
    check: null,
    scanned: false,
    ...overrides,
  }
}

beforeEach(() => {
  getReturnedItems.mockReset()
  setReturnedParcelCheck.mockReset()
  setReturnedItemCheck.mockReset()
  scanReturnedParcel.mockReset()
  recorderStart.mockReset()
  recorderStop.mockReset()
})
afterEach(cleanup)

const LINE = '11111111-1111-4111-8111-111111111111'
const TICK = 'Received Box Tee L for SP-1'

function day(parcels: ReturnedParcel[], checksAvailable = true) {
  return { from: '2026-12-26', to: '2026-12-26', checksAvailable, parcels }
}

function itemResult(
  outcome: 'received' | 'missing' | 'wrong',
  extra: Partial<{
    quantityReceived: number
    restockedQuantity: number
    note: string | null
    parcelOutcome: 'received' | 'missing_items' | 'wrong_items'
    missingQuantity: number
  }> = {},
) {
  return {
    item: {
      outcome,
      quantityReceived: extra.quantityReceived ?? 2,
      restockedQuantity: extra.restockedQuantity ?? 2,
      note: extra.note ?? null,
      checkedAt: '2026-12-26T04:00:00Z',
      checkedByName: 'Ben',
    },
    parcelCheck: {
      outcome: extra.parcelOutcome ?? 'received',
      note: null,
      checkedAt: '2026-12-26T04:00:00Z',
      checkedByName: 'Ben',
    },
    stockChange: extra.restockedQuantity ?? 2,
    missingQuantity: extra.missingQuantity ?? 0,
  }
}

describe('ReturnedItemsTab', () => {
  it('ticks each item, which puts it back in stock', async () => {
    getReturnedItems.mockResolvedValue(day([parcel('1')]))
    setReturnedItemCheck.mockResolvedValue(itemResult('received'))

    render(<ReturnedItemsTab channel={undefined} />)
    await screen.findByText('SP-1')
    expect(screen.getByText('Still missing').nextSibling?.textContent).toBe('1')
    expect(screen.getByText('0/1 checked')).toBeTruthy()

    fireEvent.click(screen.getByLabelText(TICK))
    await waitFor(() =>
      expect(setReturnedItemCheck).toHaveBeenCalledWith({
        data: {
          orderId: '1',
          kind: 'rts',
          orderItemId: LINE,
          outcome: 'received',
        },
      }),
    )
    await screen.findByText(/2 back in stock/)
    expect(screen.getByText('1/1 checked')).toBeTruthy()
    expect(screen.getByText('Still missing').nextSibling?.textContent).toBe('0')
  })

  it('reverts the tick when saving fails', async () => {
    getReturnedItems.mockResolvedValue(day([parcel('1')]))
    setReturnedItemCheck.mockRejectedValue(new Error('Forbidden'))

    render(<ReturnedItemsTab channel={undefined} />)
    const box = await screen.findByLabelText<HTMLInputElement>(TICK)
    fireEvent.click(box)
    await screen.findByText('Forbidden')
    expect(box.checked).toBe(false)
  })

  it('filters to missing and by the page channel', async () => {
    getReturnedItems.mockResolvedValue(
      day([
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
      ]),
    )

    render(<ReturnedItemsTab channel="storefront" />)
    await screen.findByText('SP-1')
    expect(screen.queryByText('SP-3')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^Missing \d/ }))
    expect(screen.getByText('SP-1')).toBeTruthy()
    expect(screen.queryByText('SP-2')).toBeNull()
  })

  it('disables ticking until the migration is applied', async () => {
    getReturnedItems.mockResolvedValue(day([parcel('1')], false))
    render(<ReturnedItemsTab channel={undefined} />)
    const box = await screen.findByLabelText<HTMLInputElement>(TICK)
    expect(box.disabled).toBe(true)
    expect(screen.getByText(/migration 0164/)).toBeTruthy()
  })

  it('hides the previous day while another day loads', async () => {
    getReturnedItems.mockReturnValue(new Promise(() => {}))
    // The day's list first, then the recent-days strip.
    getReturnedItems.mockResolvedValueOnce(day([parcel('1')]))
    getReturnedItems.mockResolvedValueOnce(day([parcel('1')]))

    render(<ReturnedItemsTab channel={undefined} />)
    await screen.findByText('SP-1')
    fireEvent.click(screen.getByLabelText('Previous day'))
    await screen.findByText('Loading parcels…')
    expect(screen.queryByText('SP-1')).toBeNull()
  })

  it('searches and filters by return type', async () => {
    getReturnedItems.mockResolvedValue(
      day([
        parcel('1', { trackingNumber: 'JT111' }),
        parcel('2', {
          key: 'buyer_return:2',
          kind: 'buyer_return',
          trackingNumber: 'JT222',
        }),
      ]),
    )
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

  it('records missing units on one item', async () => {
    getReturnedItems.mockResolvedValue(day([parcel('1')]))
    setReturnedItemCheck.mockResolvedValue(
      itemResult('missing', {
        quantityReceived: 1,
        restockedQuantity: 1,
        parcelOutcome: 'missing_items',
        missingQuantity: 1,
      }),
    )

    render(<ReturnedItemsTab channel={undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Missing' }))
    fireEvent.change(screen.getByLabelText('Missing Box Tee L'), {
      target: { value: '1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(setReturnedItemCheck).toHaveBeenCalledWith({
        data: {
          orderId: '1',
          kind: 'rts',
          orderItemId: LINE,
          outcome: 'missing',
          quantityMissing: 1,
        },
      }),
    )
    await screen.findByText(/1 missing · 1 back in stock/)
    expect(screen.getByText('1 with issues')).toBeTruthy()
    expect(screen.getByText('Still missing').nextSibling?.textContent).toBe('0')
  })

  it('needs a note to mark a different item', async () => {
    getReturnedItems.mockResolvedValue(day([parcel('1')]))
    setReturnedItemCheck.mockResolvedValue(
      itemResult('wrong', {
        quantityReceived: 0,
        restockedQuantity: 0,
        note: 'Black M instead',
        parcelOutcome: 'wrong_items',
      }),
    )

    render(<ReturnedItemsTab channel={undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Different' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Say what came back instead')).toBeTruthy()
    expect(setReturnedItemCheck).not.toHaveBeenCalled()

    fireEvent.change(
      screen.getByLabelText('What came back instead of Box Tee L'),
      { target: { value: 'Black M instead' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(setReturnedItemCheck).toHaveBeenCalledWith({
        data: {
          orderId: '1',
          kind: 'rts',
          orderItemId: LINE,
          outcome: 'wrong',
          note: 'Black M instead',
        },
      }),
    )
    await screen.findByText(/Different item: Black M instead/)
    fireEvent.click(screen.getByRole('button', { name: /^Issues/ }))
    expect(screen.getByText('SP-1')).toBeTruthy()
  })

  it('scans a tracking number and opens that parcel', async () => {
    getReturnedItems.mockResolvedValue(day([parcel('1'), parcel('2')]))
    scanReturnedParcel.mockResolvedValue({
      status: 'added',
      parcelKey: 'rts:2',
      orderNumber: 'SP-2',
      dateKey: '2026-12-26',
    })

    render(<ReturnedItemsTab channel={undefined} />)
    await screen.findByText('SP-1')
    fireEvent.change(
      screen.getByLabelText("Scan a returned parcel's tracking number"),
      { target: { value: 'JT0029371439390' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    await screen.findByText(/Added SP-2 to today's list/)
    expect(scanReturnedParcel).toHaveBeenCalledWith({
      data: { trackingNumber: 'JT0029371439390' },
    })
    await waitFor(() => expect(screen.queryByText('SP-1')).toBeNull())
    expect(screen.getByText('SP-2')).toBeTruthy()
  })

  it('says when a scanned parcel is not on the list', async () => {
    getReturnedItems.mockResolvedValue(day([parcel('1')]))
    scanReturnedParcel.mockResolvedValue({
      status: 'not_listed',
      message: 'No order has tracking number X123.',
    })
    render(<ReturnedItemsTab channel={undefined} />)
    await screen.findByText('SP-1')
    fireEvent.change(
      screen.getByLabelText("Scan a returned parcel's tracking number"),
      { target: { value: 'X123' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    await screen.findByText('No order has tracking number X123.')
    expect(screen.getByText('SP-1')).toBeTruthy()
  })

  it('shows each recent day as checked/expected and opens a day', async () => {
    const today = storeLocalDateKey(new Date().toISOString())
    const yesterday = shiftDateKey(today, -1)
    getReturnedItems.mockResolvedValue(
      day([
        parcel('1', { dateKey: today }),
        parcel('9', {
          dateKey: yesterday,
          check: {
            outcome: 'received',
            note: null,
            checkedAt: null,
            checkedByName: null,
          },
        }),
      ]),
    )
    render(<ReturnedItemsTab channel={undefined} />)
    const strip = await screen.findByRole('list', {
      name: 'Checked parcels per day',
    })
    expect(strip.querySelectorAll('button').length).toBe(14)
    await screen.findByRole('button', { name: /: 0 of 1 checked$/ })
    expect(screen.getByText('Today')).toBeTruthy()
    expect(screen.getByText('1 day not finished')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /: 1 of 1 checked$/ }))
    await waitFor(() =>
      expect(getReturnedItems).toHaveBeenCalledWith({
        data: { from: yesterday, to: yesterday },
      }),
    )
  })

  it('shows quick channel tabs with checked/expected per channel', async () => {
    getReturnedItems.mockResolvedValue(
      day([
        parcel('1', { source: 'tiktok_shop' }),
        parcel('2', { source: 'tiktok_shop' }),
        parcel('3', {
          source: 'shopee',
          check: {
            outcome: 'received',
            note: null,
            checkedAt: null,
            checkedByName: null,
          },
        }),
      ]),
    )
    const onChannelChange = vi.fn()
    render(
      <ReturnedItemsTab
        channel={undefined}
        onChannelChange={onChannelChange}
      />,
    )
    await screen.findByText('SP-1')
    const group = screen.getByRole('group', { name: 'Channel' })
    expect(group.textContent).toContain('All channels1/3')
    expect(group.textContent).toContain('TikTok Shop0/2')
    expect(group.textContent).toContain('Shopee1/1')
    expect(group.textContent).toContain('Online Store0/0')
    expect(group.textContent).not.toContain('Lazada')
    fireEvent.click(screen.getByRole('button', { name: /^Shopee/ }))
    expect(onChannelChange).toHaveBeenCalledWith('shopee')
  })

  it('starts the unboxing video on scan and stops once every item is checked', async () => {
    getReturnedItems.mockResolvedValue(day([parcel('1')]))
    scanReturnedParcel.mockResolvedValue({
      status: 'found',
      parcelKey: 'rts:1',
      orderNumber: 'SP-1',
      dateKey: '2026-12-26',
    })
    setReturnedItemCheck.mockResolvedValue(itemResult('received'))

    render(<ReturnedItemsTab channel={undefined} />)
    await screen.findByText('SP-1')
    fireEvent.change(
      screen.getByLabelText("Scan a returned parcel's tracking number"),
      { target: { value: 'JT0001' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    await waitFor(() =>
      expect(recorderStart).toHaveBeenCalledWith({
        key: 'rts:1',
        orderId: '1',
        kind: 'rts',
        orderNumber: 'SP-1',
        trackingNumber: 'JT0001',
      }),
    )
    await screen.findByRole('button', { name: 'Recording…' })
    expect(recorderStop).not.toHaveBeenCalled()

    fireEvent.click(await screen.findByLabelText(TICK))
    await waitFor(() => expect(recorderStop).toHaveBeenCalledTimes(1))
  })
})
