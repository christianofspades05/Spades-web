import { expect, it } from 'vitest'
import { findPackingProblems, needsPhotoRetry } from './delivery-problems'
import type { PackedOrder } from './delivery-problems'

const NOW = Date.parse('2027-01-02T04:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const photo = (min: number) => ({
  at: ago(min),
  contentType: 'image/jpeg',
  url: 'https://x.test/p.jpg',
})
const order = (o: Partial<PackedOrder>): PackedOrder => ({
  orderId: 'o1',
  orderName: 'SPD-1',
  orderNumber: 'SPD-1',
  packedAt: ago(30),
  photo: null,
  videoAt: null,
  sentAt: null,
  source: 'tiktok_shop',
  status: 'paid',
  photoSent: false,
  photoError: null,
  ...o,
})
const kinds = (o: Partial<PackedOrder>, live = true) =>
  findPackingProblems([order(o)], NOW, () => live).map((p) => p.kind)

it('warns when a TikTok order was packed with no photo', () => {
  expect(kinds({ packedAt: ago(5) })).toEqual(['no_photo'])
  expect(kinds({ packedAt: ago(1) })).toEqual([])
})

it('warns about an unsent photo only after retries had a chance', () => {
  expect(kinds({ photo: photo(5) })).toEqual([])
  expect(kinds({ photo: photo(12) })).toEqual(['photo_not_sent'])
  expect(kinds({ photo: photo(12), photoSent: true })).toEqual([])
})

it('warns when a website order has no video or an unsent one', () => {
  const source = 'storefront'
  expect(kinds({ source })).toEqual(['no_video'])
  expect(kinds({ source, packedAt: ago(10) })).toEqual([])
  expect(kinds({ source, videoAt: ago(5) })).toEqual(['video_not_emailed'])
  expect(kinds({ source, videoAt: ago(5), sentAt: ago(4) })).toEqual([])
})

it('ignores orders that are not meant to get anything', () => {
  expect(kinds({ source: 'lazada' })).toEqual([])
  expect(kinds({ status: 'cancelled' })).toEqual([])
  expect(kinds({}, false)).toEqual([])
})

it('retries recent unsent TikTok photos, never sent or old ones', () => {
  const retry = (o: Partial<PackedOrder>) =>
    needsPhotoRetry(order(o), NOW, () => true)
  expect(retry({ photo: photo(5) })).toBe(true)
  expect(retry({ photo: photo(1) })).toBe(false)
  expect(retry({ photo: photo(90) })).toBe(false)
  expect(retry({ photo: photo(5), photoSent: true })).toBe(false)
  expect(retry({ photo: photo(5), status: 'cancelled' })).toBe(false)
  expect(retry({ photo: photo(5), source: 'storefront' })).toBe(false)
  expect(retry({})).toBe(false)
})

it('treats Shopee like TikTok, each by its own switch', () => {
  const shopee = order({ source: 'shopee', photo: photo(12) })
  const onlyTikTok = (source: string) => source === 'tiktok_shop'
  expect(findPackingProblems([shopee], NOW, onlyTikTok)).toEqual([])
  expect(needsPhotoRetry(shopee, NOW, onlyTikTok)).toBe(false)
  const [p] = findPackingProblems([shopee], NOW, () => true)
  expect(p.message).toContain('(Shopee)')
  expect(needsPhotoRetry(shopee, NOW, () => true)).toBe(true)
})
