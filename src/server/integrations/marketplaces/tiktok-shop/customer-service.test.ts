import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MarketplaceConnection } from '#/types/entities'
import {
  openBuyerConversation,
  sendBuyerMessage,
  uploadBuyerImage,
} from './customer-service'

const connection = {
  access_token_encrypted: 'token',
  shop_cipher: 'cipher',
} as MarketplaceConnection

let calls: { url: URL; init: RequestInit }[] = []
let replies: unknown[] = []

beforeEach(() => {
  calls = []
  vi.stubEnv('TIKTOK_SHOP_APP_KEY', 'key')
  vi.stubEnv('TIKTOK_SHOP_APP_SECRET', 'secret')
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    calls.push({ url: new URL(String(url)), init })
    return Response.json({ code: 0, message: 'ok', data: replies.shift() })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it("opens the conversation with the order's own buyer", async () => {
  replies = [
    { orders: [{ id: '58', user_id: 'buyer-1' }] },
    { conversation_id: 'c1' },
  ]
  expect(await openBuyerConversation(connection, '58')).toBe('c1')
  expect(calls[0].url.searchParams.get('ids')).toBe('58')
  expect(JSON.parse(String(calls[1].init.body))).toEqual({
    buyer_user_id: 'buyer-1',
  })
})

it('stops when TikTok returns a different order', async () => {
  replies = [{ orders: [{ id: '99', user_id: 'someone-else' }] }]
  await expect(openBuyerConversation(connection, '58')).rejects.toThrow()
  expect(calls).toHaveLength(1)
})

it('uploads the image with the shop cipher and a signature', async () => {
  replies = [{ url: 'u', width: 2, height: 3 }]
  await uploadBuyerImage(connection, Buffer.from('jpg'), 'image/jpeg')
  const query = calls[0].url.searchParams
  expect(query.get('shop_cipher')).toBe('cipher')
  expect(query.get('sign')).toBeTruthy()
})

it('sends content as a JSON string', async () => {
  replies = [{ message_id: 'm1' }]
  const image = { url: 'u', width: 2, height: 3 }
  await sendBuyerMessage(connection, 'c1', { type: 'IMAGE', content: image })
  expect(calls[0].url.pathname).toBe(
    '/customer_service/202606/conversations/c1/messages',
  )
  expect(JSON.parse(String(calls[0].init.body))).toEqual({
    type: 'IMAGE',
    content: JSON.stringify(image),
  })
})
