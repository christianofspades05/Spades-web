import { expect, it, vi } from 'vitest'
import type { MarketplaceConnection } from '#/types/entities'

const callShopeeApi = vi.hoisted(() => vi.fn())
vi.mock('./client', () => ({ callShopeeApi, callShopeeApiMultipart: vi.fn() }))

const { sendChatMessage } = await import('./customer-service')

it('names the order, which Shopee requires to start a chat', async () => {
  callShopeeApi.mockResolvedValue({ message_id: 5 })
  const connection = {
    access_token_encrypted: 't',
    external_shop_id: '1',
  } as MarketplaceConnection
  const id = await sendChatMessage(connection, 7, 'SN1', {
    message_type: 'text',
    content: { text: 'hi' },
  })
  expect(id).toBe('5')
  expect(callShopeeApi.mock.calls[0][0].body).toEqual({
    to_id: 7,
    message_type: 'text',
    content: { text: 'hi' },
    source_content: { order_sn: 'SN1' },
  })
})
