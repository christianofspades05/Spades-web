import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@vercel/functions', () => ({
  getCache: () => {
    throw new Error('No cache context available')
  },
}))

const { mockGetSupabaseServerClient, mockListActiveProducts } = vi.hoisted(
  () => ({
    mockGetSupabaseServerClient: vi.fn(),
    mockListActiveProducts: vi.fn(),
  }),
)
vi.mock('#/lib/supabase/server', () => ({
  getSupabaseServerClient: mockGetSupabaseServerClient,
}))
vi.mock('#/server/products/queries', () => ({
  listActiveProducts: mockListActiveProducts,
}))

function gridRow(id: string, slug: string | null) {
  return {
    id,
    type: 'product_grid',
    page: 'home',
    brand: 'spades',
    sort_order: 0,
    title: id,
    title_ja: null,
    title_ko: null,
    title_zh: null,
    subtitle: null,
    media_url: null,
    link_url: null,
    collection_id: null,
    is_active: true,
    collections: slug ? { slug } : null,
  }
}

function supabaseReturning(rows: unknown[]) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    overrideTypes: () => Promise.resolve({ data: rows, error: null }),
  }
  return { from: () => chain }
}

describe('resolveStorefrontSections — eagerProductGrids', () => {
  beforeEach(() => {
    vi.resetModules()
    mockListActiveProducts.mockReset()
    mockListActiveProducts.mockResolvedValue([])
  })

  it('fetches only the first N rows that have a collection; the rest come back deferred and empty', async () => {
    mockGetSupabaseServerClient.mockReturnValue(
      supabaseReturning([
        gridRow('deleted', null), // no collection: doesn't count toward N
        gridRow('a', 'clearance'),
        { ...gridRow('hero', null), type: 'hero' },
        gridRow('b', 'new-release'),
        gridRow('c', 'polo'),
        gridRow('d', 'jorts'),
      ]),
    )
    const { resolveStorefrontSections } = await import('./sections')

    const result = await resolveStorefrontSections('home', 'spades', 2)

    const fetched = mockListActiveProducts.mock.calls.map(
      ([arg]) =>
        (arg as { data: { collectionSlug: string } }).data.collectionSlug,
    )
    expect(fetched).toEqual(['clearance', 'new-release'])
    const deferred = Object.fromEntries(
      result.map((s) => [
        s.id,
        s.type === 'product_grid' ? s.deferred === true : null,
      ]),
    )
    expect(deferred).toEqual({
      deleted: false,
      a: false,
      hero: null,
      b: false,
      c: true,
      d: true,
    })
    const polo = result.find((s) => s.id === 'c')
    expect(polo).toMatchObject({ collectionSlug: 'polo', products: [] })
  })

  it('renders every row when no limit is given (about page, default)', async () => {
    mockGetSupabaseServerClient.mockReturnValue(
      supabaseReturning([gridRow('a', 'one'), gridRow('b', 'two')]),
    )
    const { resolveStorefrontSections } = await import('./sections')

    const result = await resolveStorefrontSections('home', 'spades')

    expect(mockListActiveProducts).toHaveBeenCalledTimes(2)
    expect(result.some((s) => s.type === 'product_grid' && s.deferred)).toBe(
      false,
    )
  })
})
