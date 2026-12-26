import { afterEach, describe, expect, it, vi } from 'vitest'
import { optimizedImageUrl } from './image-optimize'

afterEach(() => vi.unstubAllEnvs())

describe('optimizedImageUrl', () => {
  it('asks the Shopify CDN for the size directly, keeping its version param', () => {
    expect(
      optimizedImageUrl(
        'https://cdn.shopify.com/s/files/1/05/files/Tee_1.jpg?v=178',
        640,
      ),
    ).toBe(
      'https://cdn.shopify.com/s/files/1/05/files/Tee_1.jpg?v=178&width=640',
    )
  })

  it('replaces an existing width instead of adding a second one', () => {
    const url = optimizedImageUrl(
      'https://cdn.shopify.com/a.jpg?width=2000&v=1',
      128,
    )
    expect(new URL(url).searchParams.getAll('width')).toEqual(['128'])
  })

  it('keeps every other host on the Vercel image endpoint', () => {
    vi.stubEnv('DEV', false)
    const src = 'https://x.supabase.co/storage/v1/object/public/p/a.webp'
    expect(optimizedImageUrl(src, 640)).toBe(
      `/_vercel/image?url=${encodeURIComponent(src)}&w=640&q=75`,
    )
    expect(
      optimizedImageUrl('https://cdn.shopify.com.evil.test/a.jpg', 640),
    ).toMatch(/^\/_vercel\/image/)
  })
})
