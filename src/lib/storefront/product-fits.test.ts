import { describe, expect, it } from 'vitest'
import type { Review } from '#/types/entities'
import { fitSummary, reviewPhotoFits, sortProductFits } from './product-fits'
import type { ProductFit } from './product-fits'

function fit(overrides: Partial<ProductFit>): ProductFit {
  return {
    id: 'x',
    kind: 'fit',
    images: ['a.jpg'],
    handle: null,
    firstName: null,
    instagramUrl: null,
    heightCm: null,
    bodyType: null,
    sizeWorn: null,
    fitFeedback: null,
    verifiedBuyer: false,
    featured: false,
    caption: null,
    createdAt: '2026-12-01T00:00:00Z',
    otherProducts: [],
    ...overrides,
  }
}

describe('sortProductFits', () => {
  it('puts featured first, then verified buyers, then newest', () => {
    const sorted = sortProductFits([
      fit({ id: 'old', createdAt: '2026-11-01T00:00:00Z' }),
      fit({ id: 'new', createdAt: '2026-12-03T00:00:00Z' }),
      fit({
        id: 'verified',
        verifiedBuyer: true,
        createdAt: '2026-10-01T00:00:00Z',
      }),
      fit({
        id: 'featured',
        featured: true,
        createdAt: '2026-09-01T00:00:00Z',
      }),
    ])
    expect(sorted.map((f) => f.id)).toEqual([
      'featured',
      'verified',
      'new',
      'old',
    ])
  })
})

describe('fitSummary', () => {
  it('needs at least 3 answers', () => {
    expect(
      fitSummary([
        fit({ fitFeedback: 'true_to_size' }),
        fit({ fitFeedback: 'runs_big' }),
      ]),
    ).toBeNull()
  })

  it('reports the most common answer and its share', () => {
    expect(
      fitSummary([
        fit({ fitFeedback: 'true_to_size' }),
        fit({ fitFeedback: 'true_to_size' }),
        fit({ fitFeedback: 'runs_big' }),
        fit({ fitFeedback: null }),
      ]),
    ).toEqual({ feedback: 'true_to_size', percent: 67, answers: 3 })
  })
})

describe('reviewPhotoFits', () => {
  it('turns approved review photos into cards without exposing the email', () => {
    const review = {
      id: 'r1',
      product_id: 'p',
      order_id: 'o1',
      customer_email: 'secret@example.com',
      customer_name: 'Juan Dela Cruz',
      rating: 5,
      review_text: 'Love it',
      photo_urls: ['https://x/1.jpg'],
      status: 'approved',
      created_at: '2026-12-01T00:00:00Z',
    } as unknown as Review
    const noPhotos = {
      ...review,
      id: 'r2',
      photo_urls: [],
    } as unknown as Review
    const cards = reviewPhotoFits([review, noPhotos])
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      firstName: 'Juan',
      verifiedBuyer: true,
      kind: 'review',
    })
    expect(JSON.stringify(cards)).not.toContain('secret@example.com')
  })
})
