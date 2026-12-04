// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ProductFit } from '#/lib/storefront/product-fits'

const recordVisit = vi.fn(() => Promise.resolve({ ok: true }))
vi.mock('#/server/analytics/track', () => ({
  recordVisit: (...args: unknown[]) => recordVisit(...(args as [])),
}))
vi.mock('#/server/storefront/fit-uploads', () => ({
  createFitUploadUrls: vi.fn(),
  submitFitUpload: vi.fn(),
}))
vi.mock('#/lib/supabase/client', () => ({ getSupabaseBrowserClient: vi.fn() }))
vi.mock('#/lib/analytics/visitor-id', () => ({
  getOrCreateVisitorId: () => '00000000-0000-4000-8000-000000000000',
}))
vi.mock('#/lib/utils/image-optimize', () => ({
  optimizedImageUrl: (src: string) => src,
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    params,
    className,
  }: {
    children: React.ReactNode
    params: { slug: string }
    className?: string
  }) => (
    <a href={`/products/${params.slug}`} className={className}>
      {children}
    </a>
  ),
}))

const { ProductFitsGallery } = await import('./ProductFitsGallery')

afterEach(cleanup)

function fit(overrides: Partial<ProductFit>): ProductFit {
  return {
    id: 'f1',
    kind: 'fit',
    images: ['https://x/1.webp'],
    handle: 'lowjell',
    firstName: null,
    instagramUrl: null,
    heightCm: 170,
    bodyType: 'athletic',
    sizeWorn: 'L',
    fitFeedback: 'true_to_size',
    verifiedBuyer: true,
    featured: false,
    caption: null,
    createdAt: '2026-12-01T00:00:00Z',
    otherProducts: [{ id: 'p2', slug: 'jorts', name: 'Jorts', image: null }],
    ...overrides,
  }
}

function renderGallery(fits: ProductFit[], onShopSize = vi.fn()) {
  render(
    <ProductFitsGallery
      fits={fits}
      productId="7db42714-0a93-4950-a758-30321c9e4812"
      productName="Boxy Tee"
      brand="spades"
      path="/products/boxy-tee"
      layout="section"
      onShopSize={onShopSize}
    />,
  )
  return onShopSize
}

describe('ProductFitsGallery', () => {
  it('shows the empty state with an upload button', () => {
    renderGallery([])
    expect(screen.getByText('Be the first to show your fit')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Upload your fit/ })).toBeTruthy()
  })

  it('shows height, body type, size, fit badge, verified badge and shop the look', () => {
    renderGallery([fit({})])
    expect(screen.getByText('@lowjell')).toBeTruthy()
    expect(screen.getByText(`5'7" · Athletic · Wearing L`)).toBeTruthy()
    expect(screen.getByText('True to size')).toBeTruthy()
    expect(screen.getByText('Verified buyer')).toBeTruthy()
    expect(
      screen.getByRole('link', { name: /Jorts/ }).getAttribute('href'),
    ).toBe('/products/jorts')
  })

  it('shows the fit summary only with 3+ answers', () => {
    renderGallery([fit({ id: 'a' }), fit({ id: 'b' })])
    expect(screen.queryByText(/Most people say/)).toBeNull()
    cleanup()
    renderGallery([
      fit({ id: 'a' }),
      fit({ id: 'b' }),
      fit({ id: 'c', fitFeedback: 'runs_big' }),
    ])
    expect(screen.getByText(/Most people say/)).toBeTruthy()
    expect(screen.getByText('True to size (67%)')).toBeTruthy()
  })

  it('opens the viewer and "Shop this size" picks that size', () => {
    const onShopSize = renderGallery([fit({})])
    fireEvent.click(
      screen.getByRole('button', { name: "View @lowjell's photo" }),
    )
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(
      screen.getByRole('button', { name: /Shop this size \(L\)/ }),
    )
    expect(onShopSize).toHaveBeenCalledWith('L')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(recordVisit).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: 'ugc_shop_this_size' }),
      }),
    )
  })

  it('opens the upload form and tracks it', () => {
    renderGallery([fit({})])
    fireEvent.click(screen.getByRole('button', { name: /Upload your fit/ }))
    expect(screen.getByRole('dialog', { name: 'Upload your fit' })).toBeTruthy()
    expect(
      screen.getByText(/I own this photo and allow SPADES to show it/),
    ).toBeTruthy()
    expect(recordVisit).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: 'ugc_upload_open' }),
      }),
    )
  })
})
