import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createSharedCache } from './shared-cache'

const { mockGetCache } = vi.hoisted(() => ({ mockGetCache: vi.fn() }))

vi.mock('@vercel/functions', () => ({
  getCache: mockGetCache,
}))

function fakeCache(
  overrides: Partial<
    Record<'get' | 'set' | 'delete' | 'expireTag', unknown>
  > = {},
) {
  return {
    get: vi.fn(async () => null),
    set: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    expireTag: vi.fn(async () => undefined),
    ...overrides,
  }
}

describe('createSharedCache', () => {
  beforeEach(() => {
    mockGetCache.mockReset()
  })

  it('returns the cached value on a hit, without calling compute', async () => {
    const cache = fakeCache({ get: vi.fn(async () => ({ hello: 'cached' })) })
    mockGetCache.mockReturnValue(cache)
    const compute = vi.fn(async () => ({ hello: 'fresh' }))

    const shared = createSharedCache<{ hello: string }>(60)
    const result = await shared.get('key', compute)

    expect(result).toEqual({ hello: 'cached' })
    expect(compute).not.toHaveBeenCalled()
  })

  it('computes and stores on a miss (cache.get returns null)', async () => {
    const cache = fakeCache()
    mockGetCache.mockReturnValue(cache)
    const compute = vi.fn(async () => ({ hello: 'fresh' }))

    const shared = createSharedCache<{ hello: string }>(60)
    const result = await shared.get('key', compute)

    expect(result).toEqual({ hello: 'fresh' })
    expect(compute).toHaveBeenCalledTimes(1)
    expect(cache.set).toHaveBeenCalledWith(
      'key',
      { hello: 'fresh' },
      { ttl: 60, tags: undefined },
    )
  })

  it('passes tags through to cache.set', async () => {
    const cache = fakeCache()
    mockGetCache.mockReturnValue(cache)

    const shared = createSharedCache<string>(300)
    await shared.get('key', async () => 'value', { tags: ['collection:abc'] })

    expect(cache.set).toHaveBeenCalledWith('key', 'value', {
      ttl: 300,
      tags: ['collection:abc'],
    })
  })

  it('falls back to compute() when cache.get() throws — the store must keep working', async () => {
    const cache = fakeCache({
      get: vi.fn(async () => {
        throw new Error('Runtime Cache timeout')
      }),
    })
    mockGetCache.mockReturnValue(cache)
    const compute = vi.fn(async () => 'correct-result')

    const shared = createSharedCache<string>(60)
    const result = await shared.get('key', compute)

    expect(result).toBe('correct-result')
    expect(compute).toHaveBeenCalledTimes(1)
  })

  it('still returns the correct, already-computed result when cache.set() throws', async () => {
    const cache = fakeCache({
      set: vi.fn(async () => {
        throw new Error('Runtime Cache unavailable')
      }),
    })
    mockGetCache.mockReturnValue(cache)

    const shared = createSharedCache<string>(60)
    const result = await shared.get('key', async () => 'correct-result')

    expect(result).toBe('correct-result')
  })

  it('falls back to compute() when getCache() itself throws (no cache context available)', async () => {
    mockGetCache.mockImplementation(() => {
      throw new Error('No cache available in the context')
    })
    const compute = vi.fn(async () => 'correct-result')

    const shared = createSharedCache<string>(60)
    const result = await shared.get('key', compute)

    expect(result).toBe('correct-result')
    expect(compute).toHaveBeenCalledTimes(1)
  })

  it('treats a malformed/invalid cached value as a miss and recomputes', async () => {
    const cache = fakeCache({
      get: vi.fn(async () => ({ unexpected: 'shape' })),
    })
    mockGetCache.mockReturnValue(cache)
    const isValid = (value: unknown): value is { hello: string } =>
      typeof value === 'object' && value !== null && 'hello' in value
    const compute = vi.fn(async () => ({ hello: 'fresh-and-correct' }))

    const shared = createSharedCache<{ hello: string }>(60)
    const result = await shared.get('key', compute, { isValid })

    expect(result).toEqual({ hello: 'fresh-and-correct' })
    expect(compute).toHaveBeenCalledTimes(1)
  })

  it('does not call compute() twice when isValid accepts the cached shape', async () => {
    const cache = fakeCache({
      get: vi.fn(async () => ({ hello: 'cached-and-valid' })),
    })
    mockGetCache.mockReturnValue(cache)
    const isValid = (value: unknown): value is { hello: string } =>
      typeof value === 'object' && value !== null && 'hello' in value
    const compute = vi.fn(async () => ({ hello: 'fresh' }))

    const shared = createSharedCache<{ hello: string }>(60)
    const result = await shared.get('key', compute, { isValid })

    expect(result).toEqual({ hello: 'cached-and-valid' })
    expect(compute).not.toHaveBeenCalled()
  })

  describe('single-flight deduplication', () => {
    it('collapses 13 concurrent callers on a MISS into one get/compute/set', async () => {
      const cache = fakeCache()
      mockGetCache.mockReturnValue(cache)
      const compute = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 5))
        return 'fresh-result'
      })

      const shared = createSharedCache<string>(60)
      const results = await Promise.all(
        Array.from({ length: 13 }, () => shared.get('key', compute)),
      )

      expect(results).toEqual(Array(13).fill('fresh-result'))
      expect(cache.get).toHaveBeenCalledTimes(1)
      expect(compute).toHaveBeenCalledTimes(1)
      expect(cache.set).toHaveBeenCalledTimes(1)
    })

    it('collapses 13 concurrent callers on a HIT into one get, no compute/set', async () => {
      const cache = fakeCache({ get: vi.fn(async () => 'cached-result') })
      mockGetCache.mockReturnValue(cache)
      const compute = vi.fn(async () => 'fresh-result')

      const shared = createSharedCache<string>(60)
      const results = await Promise.all(
        Array.from({ length: 13 }, () => shared.get('key', compute)),
      )

      expect(results).toEqual(Array(13).fill('cached-result'))
      expect(cache.get).toHaveBeenCalledTimes(1)
      expect(compute).not.toHaveBeenCalled()
      expect(cache.set).not.toHaveBeenCalled()
    })

    it('cleans up the in-flight map on rejection so the next call retries fresh', async () => {
      const cache = fakeCache()
      mockGetCache.mockReturnValue(cache)
      let attempt = 0
      const compute = vi.fn(async () => {
        attempt += 1
        if (attempt === 1) throw new Error('transient failure')
        return 'recovered-result'
      })

      const shared = createSharedCache<string>(60)
      await expect(shared.get('key', compute)).rejects.toThrow(
        'transient failure',
      )

      const result = await shared.get('key', compute)
      expect(result).toBe('recovered-result')
      expect(compute).toHaveBeenCalledTimes(2)
    })

    it('deduplicates concurrent callers even when Runtime Cache GET fails (fallback path)', async () => {
      const cache = fakeCache({
        get: vi.fn(async () => {
          throw new Error('Runtime Cache timeout')
        }),
      })
      mockGetCache.mockReturnValue(cache)
      const compute = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 5))
        return 'fallback-result'
      })

      const shared = createSharedCache<string>(60)
      const results = await Promise.all(
        Array.from({ length: 13 }, () => shared.get('key', compute)),
      )

      expect(results).toEqual(Array(13).fill('fallback-result'))
      expect(cache.get).toHaveBeenCalledTimes(1)
      expect(compute).toHaveBeenCalledTimes(1)
    })

    it('returns the correct result to every waiter even when Runtime Cache SET fails', async () => {
      const cache = fakeCache({
        set: vi.fn(async () => {
          throw new Error('Runtime Cache unavailable')
        }),
      })
      mockGetCache.mockReturnValue(cache)
      const compute = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 5))
        return 'correct-result'
      })

      const shared = createSharedCache<string>(60)
      const results = await Promise.all(
        Array.from({ length: 13 }, () => shared.get('key', compute)),
      )

      expect(results).toEqual(Array(13).fill('correct-result'))
      expect(compute).toHaveBeenCalledTimes(1)
    })

    it('executes different keys independently, not sharing a single in-flight operation', async () => {
      const cache = fakeCache()
      mockGetCache.mockReturnValue(cache)
      const computeA = vi.fn(async () => 'result-a')
      const computeB = vi.fn(async () => 'result-b')

      const shared = createSharedCache<string>(60)
      const [a, b] = await Promise.all([
        shared.get('key-a', computeA),
        shared.get('key-b', computeB),
      ])

      expect(a).toBe('result-a')
      expect(b).toBe('result-b')
      expect(computeA).toHaveBeenCalledTimes(1)
      expect(computeB).toHaveBeenCalledTimes(1)
    })

    it('does not serve a later, non-overlapping request from the single-flight map', async () => {
      const cache = fakeCache()
      mockGetCache.mockReturnValue(cache)
      const compute = vi.fn(async () => 'result')

      const shared = createSharedCache<string>(60)
      await shared.get('key', compute)
      await shared.get('key', compute)

      expect(cache.get).toHaveBeenCalledTimes(2)
      expect(compute).toHaveBeenCalledTimes(2)
    })
  })

  describe('function-form tags', () => {
    it('derives tags from the resolved value on a miss', async () => {
      const cache = fakeCache()
      mockGetCache.mockReturnValue(cache)

      const shared = createSharedCache<{ id: string }>(300)
      await shared.get('slug-a', async () => ({ id: 'collection-1' }), {
        tags: (value) => [`collection:${value.id}`],
      })

      expect(cache.set).toHaveBeenCalledWith(
        'slug-a',
        { id: 'collection-1' },
        { ttl: 300, tags: ['collection:collection-1'] },
      )
    })

    it('never calls the tags function on a hit (nothing was computed to derive tags from)', async () => {
      const cache = fakeCache({ get: vi.fn(async () => ({ id: 'cached' })) })
      mockGetCache.mockReturnValue(cache)
      const tagsFn = vi.fn((value: { id: string }) => [
        `collection:${value.id}`,
      ])

      const shared = createSharedCache<{ id: string }>(300)
      const result = await shared.get('slug-a', async () => ({ id: 'fresh' }), {
        tags: tagsFn,
      })

      expect(result).toEqual({ id: 'cached' })
      expect(tagsFn).not.toHaveBeenCalled()
      expect(cache.set).not.toHaveBeenCalled()
    })

    it('still accepts a plain array of tags unchanged (existing callers)', async () => {
      const cache = fakeCache()
      mockGetCache.mockReturnValue(cache)

      const shared = createSharedCache<string>(300)
      await shared.get('key', async () => 'value', { tags: ['collection:abc'] })

      expect(cache.set).toHaveBeenCalledWith('key', 'value', {
        ttl: 300,
        tags: ['collection:abc'],
      })
    })
  })

  describe('invalidate', () => {
    it('calls Runtime Cache expireTag with the given tags', async () => {
      const cache = fakeCache()
      mockGetCache.mockReturnValue(cache)

      const shared = createSharedCache<string>(300)
      await shared.invalidate(['collection:abc', 'collection:def'])

      expect(cache.expireTag).toHaveBeenCalledWith([
        'collection:abc',
        'collection:def',
      ])
    })

    it('is a no-op when given an empty tag list', async () => {
      const cache = fakeCache()
      mockGetCache.mockReturnValue(cache)

      const shared = createSharedCache<string>(300)
      await shared.invalidate([])

      expect(mockGetCache).not.toHaveBeenCalled()
      expect(cache.expireTag).not.toHaveBeenCalled()
    })

    it('fails open (does not throw) when getCache() itself throws', async () => {
      mockGetCache.mockImplementation(() => {
        throw new Error('No cache available in the context')
      })

      const shared = createSharedCache<string>(300)
      await expect(
        shared.invalidate(['collection:abc']),
      ).resolves.toBeUndefined()
    })

    it('fails open (does not throw) when expireTag() itself throws', async () => {
      const cache = fakeCache({
        expireTag: vi.fn(async () => {
          throw new Error('Runtime Cache unavailable')
        }),
      })
      mockGetCache.mockReturnValue(cache)

      const shared = createSharedCache<string>(300)
      await expect(
        shared.invalidate(['collection:abc']),
      ).resolves.toBeUndefined()
    })
  })
})

describe('createSharedCache memory layer', () => {
  beforeEach(() => {
    mockGetCache.mockReset()
    vi.useRealTimers()
  })

  it('is off by default: every get goes back to Runtime Cache', async () => {
    const cache = fakeCache({ get: vi.fn(async () => 'cached') })
    mockGetCache.mockReturnValue(cache)
    const shared = createSharedCache<string>(60)
    await shared.get('key', async () => 'fresh')
    await shared.get('key', async () => 'fresh')
    expect(cache.get).toHaveBeenCalledTimes(2)
  })

  it('serves repeat gets from memory within localTtlSeconds', async () => {
    const cache = fakeCache({ get: vi.fn(async () => 'cached') })
    mockGetCache.mockReturnValue(cache)
    const shared = createSharedCache<string>(60, { localTtlSeconds: 5 })
    expect(await shared.get('key', async () => 'fresh')).toBe('cached')
    expect(await shared.get('key', async () => 'fresh')).toBe('cached')
    expect(cache.get).toHaveBeenCalledTimes(1)
  })

  it('goes back to Runtime Cache once the memory entry expires', async () => {
    vi.useFakeTimers()
    const cache = fakeCache({ get: vi.fn(async () => 'cached') })
    mockGetCache.mockReturnValue(cache)
    const shared = createSharedCache<string>(60, { localTtlSeconds: 5 })
    await shared.get('key', async () => 'fresh')
    vi.advanceTimersByTime(5001)
    await shared.get('key', async () => 'fresh')
    expect(cache.get).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('remembers freshly computed values too', async () => {
    const cache = fakeCache()
    mockGetCache.mockReturnValue(cache)
    const compute = vi.fn(async () => 'fresh')
    const shared = createSharedCache<string>(60, { localTtlSeconds: 5 })
    await shared.get('key', compute)
    await shared.get('key', compute)
    expect(compute).toHaveBeenCalledTimes(1)
    expect(cache.set).toHaveBeenCalledTimes(1)
  })

  it('does not remember a failed compute', async () => {
    mockGetCache.mockReturnValue(fakeCache())
    const compute = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('ok')
    const shared = createSharedCache<string>(60, { localTtlSeconds: 5 })
    await expect(shared.get('key', compute)).rejects.toThrow('boom')
    expect(await shared.get('key', compute)).toBe('ok')
  })

  it('invalidate clears the memory layer on this instance', async () => {
    const cache = fakeCache({ get: vi.fn(async () => 'cached') })
    mockGetCache.mockReturnValue(cache)
    const shared = createSharedCache<string>(60, { localTtlSeconds: 5 })
    await shared.get('key', async () => 'fresh')
    await shared.invalidate(['tag'])
    await shared.get('key', async () => 'fresh')
    expect(cache.get).toHaveBeenCalledTimes(2)
  })

  it('never keeps memory entries longer than the shared TTL', async () => {
    vi.useFakeTimers()
    const cache = fakeCache({ get: vi.fn(async () => 'cached') })
    mockGetCache.mockReturnValue(cache)
    const shared = createSharedCache<string>(2, { localTtlSeconds: 60 })
    await shared.get('key', async () => 'fresh')
    vi.advanceTimersByTime(2001)
    await shared.get('key', async () => 'fresh')
    expect(cache.get).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
})
