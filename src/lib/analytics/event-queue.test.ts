// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_BATCH_SIZE,
  queueStorefrontVisit,
  resetStorefrontVisitQueueForTests,
} from './event-queue'

const VISITOR = '00000000-0000-4000-8000-000000000000'

function sentBodies(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.map(
    (call) =>
      JSON.parse((call[1] as RequestInit).body as string) as {
        events: { eventType?: string; ageMs: number }[]
      },
  )
}

describe('queueStorefrontVisit', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    resetStorefrontVisitQueueForTests()
    fetchMock = vi.fn(() => Promise.resolve(new Response('{}')))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('sends a burst of events as one request after the delay', () => {
    queueStorefrontVisit({ visitorId: VISITOR, path: '/products/a' })
    queueStorefrontVisit({
      visitorId: VISITOR,
      path: '/products/a',
      eventType: 'product_view',
    })
    expect(fetchMock).not.toHaveBeenCalled()

    vi.advanceTimersByTime(4000)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/track/events')
    const [body] = sentBodies(fetchMock)
    expect(body.events).toHaveLength(2)
    expect(body.events[1].eventType).toBe('product_view')
    expect(body.events[0].ageMs).toBe(4000)
  })

  it('waits longer between later batches, so several pages share one request', () => {
    queueStorefrontVisit({ visitorId: VISITOR, path: '/' })
    vi.advanceTimersByTime(4000)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    queueStorefrontVisit({ visitorId: VISITOR, path: '/products/a' })
    vi.advanceTimersByTime(12_000)
    queueStorefrontVisit({ visitorId: VISITOR, path: '/products/b' })
    vi.advanceTimersByTime(7999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const body = sentBodies(fetchMock)[1]
    expect(body.events.map((e) => e.ageMs)).toEqual([20_000, 8000])
  })

  it('sends straight away once a full batch is waiting', () => {
    for (let i = 0; i < MAX_BATCH_SIZE; i++) {
      queueStorefrontVisit({ visitorId: VISITOR, path: `/p/${i}` })
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sentBodies(fetchMock)[0].events).toHaveLength(MAX_BATCH_SIZE)
  })

  it('flushes with sendBeacon when the page is hidden', () => {
    const sendBeacon = vi.fn(() => true)
    vi.stubGlobal('navigator', { ...navigator, sendBeacon })
    queueStorefrontVisit({ visitorId: VISITOR, path: '/' })

    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      configurable: true,
    })
    document.dispatchEvent(new Event('visibilitychange'))

    expect(sendBeacon).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
    // Nothing left to send when the timer would have fired.
    vi.advanceTimersByTime(4000)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never throws when fetch is unavailable', () => {
    vi.stubGlobal('fetch', () => {
      throw new Error('offline')
    })
    queueStorefrontVisit({ visitorId: VISITOR, path: '/' })
    expect(() => vi.advanceTimersByTime(4000)).not.toThrow()
  })
})
