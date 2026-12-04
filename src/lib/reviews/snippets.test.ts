import { describe, expect, it } from 'vitest'
import {
  formatReviewerName,
  pickReviewSnippets,
  ratingBreakdown,
  sortReviews,
  truncateSnippet,
} from './snippets'
import type { PublicReview } from './snippets'

let n = 0
function review(overrides: Partial<PublicReview> = {}): PublicReview {
  n += 1
  return {
    id: `r${n}`,
    rating: 5,
    reviewText: 'Really nice hoodie, arrived quickly and looks great on me.',
    photoUrls: [],
    createdAt: `2026-11-${String(10 + (n % 15)).padStart(2, '0')}T00:00:00Z`,
    displayName: 'Maria S.',
    verified: false,
    size: null,
    ...overrides,
  }
}

describe('pickReviewSnippets', () => {
  it('puts photo reviews first, even older ones', () => {
    const photo = review({
      photoUrls: ['https://x/p.jpg'],
      createdAt: '2026-01-01T00:00:00Z',
    })
    const recent = review({ createdAt: '2026-12-01T00:00:00Z' })
    expect(pickReviewSnippets([recent, photo]).map((r) => r.id)).toEqual([
      photo.id,
      recent.id,
    ])
  })

  it('never picks reviews under 4 stars or with short text and no photo', () => {
    const low = review({ rating: 3, photoUrls: ['https://x/p.jpg'] })
    const short = review({ reviewText: 'Nice!' })
    const ok = review({ rating: 4 })
    expect(pickReviewSnippets([low, short, ok]).map((r) => r.id)).toEqual([
      ok.id,
    ])
  })

  it('prefers fit / quality / fabric mentions over newer generic text', () => {
    const generic = review({
      reviewText: 'Super happy with my order, will buy again for sure!!',
      createdAt: '2026-12-02T00:00:00Z',
    })
    const fit = review({
      reviewText: 'The fabric is thick and the fit is true to size, love it.',
      createdAt: '2026-10-01T00:00:00Z',
    })
    expect(pickReviewSnippets([generic, fit])[0]?.id).toBe(fit.id)
  })

  it('falls back to newest first and caps at the limit', () => {
    const a = review({ createdAt: '2026-11-01T00:00:00Z' })
    const b = review({ createdAt: '2026-11-03T00:00:00Z' })
    const c = review({ createdAt: '2026-11-02T00:00:00Z' })
    expect(pickReviewSnippets([a, b, c]).map((r) => r.id)).toEqual([b.id, c.id])
  })

  it('returns nothing when no review qualifies', () => {
    expect(pickReviewSnippets([review({ rating: 2 })])).toEqual([])
  })
})

describe('truncateSnippet', () => {
  it('leaves short text alone', () => {
    expect(truncateSnippet('Great fit.')).toBe('Great fit.')
  })
  it('cuts long text at a word and adds an ellipsis, within 120 chars', () => {
    const long = 'word '.repeat(60)
    const out = truncateSnippet(long)
    expect(out.endsWith('…')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(121)
    expect(out).not.toMatch(/\s…$/)
  })
})

describe('formatReviewerName', () => {
  it('first name + last initial', () => {
    expect(formatReviewerName('maria clara santos')).toBe('Maria S.')
    expect(formatReviewerName('Jun')).toBe('Jun')
    expect(formatReviewerName('  ')).toBeNull()
    expect(formatReviewerName(null)).toBeNull()
  })
})

describe('sortReviews / ratingBreakdown', () => {
  it('filters to photo reviews and sorts newest', () => {
    const p = review({ photoUrls: ['https://x/1.jpg'] })
    const q = review()
    expect(sortReviews([q, p], 'newest', true).map((r) => r.id)).toEqual([p.id])
  })

  it('most helpful ranks a photo + verified review above a bare 5★', () => {
    const bare = review({ reviewText: null })
    const rich = review({
      rating: 4,
      photoUrls: ['https://x/1.jpg'],
      verified: true,
    })
    expect(sortReviews([bare, rich], 'helpful')[0]?.id).toBe(rich.id)
  })

  it('counts stars 5 → 1 and averages', () => {
    const b = ratingBreakdown([
      review({ rating: 5 }),
      review({ rating: 5 }),
      review({ rating: 4 }),
      review({ rating: 1 }),
    ])
    expect(b.counts).toEqual([2, 1, 0, 0, 1])
    expect(b.total).toBe(4)
    expect(b.average).toBe(3.75)
  })
})
