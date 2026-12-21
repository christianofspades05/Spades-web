import { beforeEach, describe, expect, it, vi } from 'vitest'

const { url, cookie, setResponseHeader } = vi.hoisted(() => ({
  url: { value: 'https://www.spades-official.com/_serverFn/abc?payload=x' },
  cookie: { value: undefined as string | undefined },
  setResponseHeader: vi.fn(),
}))

vi.mock('@tanstack/react-start/server', () => ({
  getRequestUrl: () => new URL(url.value),
  getRequestHeader: (name: string) =>
    name === 'cookie' ? cookie.value : undefined,
  setResponseHeader,
}))

const { allowPublicCdnCacheForServerFn } = await import('./public-cdn-cache')

describe('allowPublicCdnCacheForServerFn', () => {
  beforeEach(() => {
    setResponseHeader.mockReset()
    url.value = 'https://www.spades-official.com/_serverFn/abc?payload=x'
    cookie.value = undefined
  })

  it('marks an anonymous server-function GET as CDN-cacheable', () => {
    allowPublicCdnCacheForServerFn()
    expect(setResponseHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
    )
  })

  it('leaves SSR page requests alone (e.g. /cart)', () => {
    url.value = 'https://www.spades-official.com/cart'
    allowPublicCdnCacheForServerFn()
    expect(setResponseHeader).not.toHaveBeenCalled()
  })

  it('never caches a response for a signed-in visitor', () => {
    cookie.value = 'theme=x; sb-nkktrnpkjmzauhbdhufg-auth-token.0=base64-abc'
    allowPublicCdnCacheForServerFn()
    expect(setResponseHeader).not.toHaveBeenCalled()
  })

  it('still caches when only unrelated cookies are present', () => {
    cookie.value = '_fbp=fb.1.123; spades_cart=abc'
    allowPublicCdnCacheForServerFn()
    expect(setResponseHeader).toHaveBeenCalledTimes(1)
  })
})
