import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { RootLoaderData } from '#/server/storefront/root-loader'

const { mockGetRootLoaderData } = vi.hoisted(() => ({
  mockGetRootLoaderData: vi.fn(),
}))

vi.mock('#/server/storefront/root-loader', () => ({
  getRootLoaderData: mockGetRootLoaderData,
}))

function fakeRootData(overrides: Partial<RootLoaderData> = {}): RootLoaderData {
  return {
    geoDefaultCurrency: null,
    geoCountry: null,
    storefrontScope: { brand: 'spades' } as RootLoaderData['storefrontScope'],
    maintenanceMode: false,
    banner: [],
    emailCapturePopupEnabled: false,
    cardSizesKilled: false,
    seasonalTheme: null,
    ...overrides,
  }
}

// Vitest's default test environment is Node (no `window`), matching the
// SSR/server code path — the "client" tests below simulate a browser by
// stubbing a global `window`, then restore the original after each test.
// Each test re-imports the module fresh (vi.resetModules) since it holds
// its cache in module-scoped state that must not leak between cases.
async function freshModule() {
  vi.resetModules()
  return import('./root-loader-cache')
}

describe('getRootLoaderDataCached', () => {
  const hadWindow = typeof window !== 'undefined'

  beforeEach(() => {
    mockGetRootLoaderData.mockReset()
    ;(globalThis as { window?: unknown }).window = {}
  })

  afterEach(() => {
    vi.useRealTimers()
    if (!hadWindow) delete (globalThis as { window?: unknown }).window
  })

  it('1. fresh call: serverFn executes', async () => {
    mockGetRootLoaderData.mockResolvedValue(fakeRootData())
    const { getRootLoaderDataCached } = await freshModule()

    const result = await getRootLoaderDataCached()

    expect(mockGetRootLoaderData).toHaveBeenCalledTimes(1)
    expect(result).toEqual(fakeRootData())
  })

  it('2. second call within 5 minutes: serverFn does NOT execute again', async () => {
    vi.useFakeTimers()
    mockGetRootLoaderData.mockResolvedValue(fakeRootData())
    const { getRootLoaderDataCached } = await freshModule()

    const first = await getRootLoaderDataCached()
    vi.advanceTimersByTime(4 * 60_000)
    const second = await getRootLoaderDataCached()

    expect(mockGetRootLoaderData).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
  })

  it('3. call after 5 minutes: serverFn executes again', async () => {
    vi.useFakeTimers()
    mockGetRootLoaderData
      .mockResolvedValueOnce(fakeRootData({ maintenanceMode: false }))
      .mockResolvedValueOnce(fakeRootData({ maintenanceMode: true }))
    const { getRootLoaderDataCached } = await freshModule()

    const first = await getRootLoaderDataCached()
    vi.advanceTimersByTime(5 * 60_000)
    const second = await getRootLoaderDataCached()

    expect(mockGetRootLoaderData).toHaveBeenCalledTimes(2)
    expect(first.maintenanceMode).toBe(false)
    expect(second.maintenanceMode).toBe(true)
  })

  it('4. concurrent calls on empty cache: exactly one serverFn execution', async () => {
    let resolveFn!: (value: RootLoaderData) => void
    mockGetRootLoaderData.mockReturnValue(
      new Promise<RootLoaderData>((resolve) => {
        resolveFn = resolve
      }),
    )
    const { getRootLoaderDataCached } = await freshModule()

    const calls = [
      getRootLoaderDataCached(),
      getRootLoaderDataCached(),
      getRootLoaderDataCached(),
    ]
    resolveFn(fakeRootData())
    const results = await Promise.all(calls)

    expect(mockGetRootLoaderData).toHaveBeenCalledTimes(1)
    expect(results[0]).toEqual(results[1])
    expect(results[1]).toEqual(results[2])
  })

  it('5. failed serverFn: result not cached, next call retries', async () => {
    mockGetRootLoaderData
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce(fakeRootData())
    const { getRootLoaderDataCached } = await freshModule()

    await expect(getRootLoaderDataCached()).rejects.toThrow('network blip')
    const result = await getRootLoaderDataCached()

    expect(mockGetRootLoaderData).toHaveBeenCalledTimes(2)
    expect(result).toEqual(fakeRootData())
  })

  it('6. server-side (no window): always resolves fresh, cache bypassed entirely', async () => {
    delete (globalThis as { window?: unknown }).window
    mockGetRootLoaderData.mockResolvedValue(fakeRootData())
    const { getRootLoaderDataCached } = await freshModule()

    await getRootLoaderDataCached()
    await getRootLoaderDataCached()
    await getRootLoaderDataCached()

    expect(mockGetRootLoaderData).toHaveBeenCalledTimes(3)
  })

  it('7. resolved shape matches RootLoaderData exactly — existing consumers see an identical shape', async () => {
    const data = fakeRootData({
      banner: [{ text: 'Sale', textJa: null, textKo: null, textZh: null }],
      geoCountry: 'PH',
    })
    mockGetRootLoaderData.mockResolvedValue(data)
    const { getRootLoaderDataCached } = await freshModule()

    const result = await getRootLoaderDataCached()

    expect(result).toEqual(data)
    expect(Object.keys(result).sort()).toEqual(
      [
        'banner',
        'cardSizesKilled',
        'emailCapturePopupEnabled',
        'geoCountry',
        'geoDefaultCurrency',
        'maintenanceMode',
        'seasonalTheme',
        'storefrontScope',
      ].sort(),
    )
  })

  it('8. failed refresh: keeps the data the page was rendered with, and retries next time', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fresh = fakeRootData({ geoCountry: 'JP' })
    mockGetRootLoaderData
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce(fresh)
    const { getRootLoaderDataCached, rememberRootLoaderData } =
      await freshModule()
    const rendered = fakeRootData({ geoCountry: 'PH' })
    rememberRootLoaderData(rendered)

    expect(await getRootLoaderDataCached()).toEqual(rendered)
    expect(await getRootLoaderDataCached()).toEqual(fresh)
    expect(mockGetRootLoaderData).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('9. failed refresh after a good one: keeps the newest good data', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const newest = fakeRootData({ geoCountry: 'JP' })
    mockGetRootLoaderData
      .mockResolvedValueOnce(newest)
      .mockRejectedValueOnce(new Error('network blip'))
    const { getRootLoaderDataCached, rememberRootLoaderData } =
      await freshModule()
    rememberRootLoaderData(fakeRootData({ geoCountry: 'PH' }))

    await getRootLoaderDataCached()
    vi.advanceTimersByTime(5 * 60_000)

    expect(await getRootLoaderDataCached()).toEqual(newest)
    warn.mockRestore()
  })

  it('10. redirects still go through, even with data to fall back on', async () => {
    const { redirect } = await import('@tanstack/react-router')
    const { getRootLoaderDataCached, rememberRootLoaderData } =
      await freshModule()
    rememberRootLoaderData(fakeRootData())
    const target = redirect({ href: 'https://example.com/' })
    mockGetRootLoaderData.mockRejectedValue(target)

    await expect(getRootLoaderDataCached()).rejects.toBe(target)
  })
})
