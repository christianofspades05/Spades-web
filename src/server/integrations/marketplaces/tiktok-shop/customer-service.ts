/**
 * TikTok Shop buyer chat (Customer Service API, `seller.customer_service`
 * scope). Send-only: used to give a buyer the packing photo of their own
 * order. Buyer messages are never read or stored; staff answer replies in
 * Seller Center.
 *
 * Shapes are from TikTok's Partner Center docs, not yet confirmed live:
 *   POST /customer_service/202309/conversations
 *   POST /customer_service/202309/images/upload
 *   POST /customer_service/202606/conversations/{id}/messages
 * TikTok allows a shop to open a conversation with a buyer who ordered in
 * the past 60 days.
 */
import { callTikTokApi, callTikTokApiMultipart } from './client'
import type { MarketplaceConnection } from '#/types/entities'

function auth(connection: MarketplaceConnection) {
  if (!connection.access_token_encrypted) {
    throw new Error('TikTok Shop connection has no access token.')
  }
  return {
    accessToken: connection.access_token_encrypted,
    shopCipher: connection.shop_cipher ?? undefined,
  }
}

/** Opens (or reopens) the shop's conversation with the order's buyer. */
export async function openBuyerConversation(
  connection: MarketplaceConnection,
  externalOrderId: string,
): Promise<string> {
  const { orders } = await callTikTokApi<{
    orders?: { id: string; user_id?: string }[]
  }>({
    method: 'GET',
    path: '/order/202309/orders',
    ...auth(connection),
    query: { ids: externalOrderId },
  })
  const buyerUserId = orders?.find((o) => o.id === externalOrderId)?.user_id
  if (!buyerUserId) {
    throw new Error('TikTok did not return a buyer for this order.')
  }
  const { conversation_id } = await callTikTokApi<{ conversation_id?: string }>(
    {
      method: 'POST',
      path: '/customer_service/202309/conversations',
      ...auth(connection),
      body: { buyer_user_id: buyerUserId },
    },
  )
  if (!conversation_id) throw new Error('TikTok did not open a conversation.')
  return conversation_id
}

export interface BuyerImage {
  url: string
  width: number
  height: number
}

export async function uploadBuyerImage(
  connection: MarketplaceConnection,
  photo: Buffer,
  contentType: string,
): Promise<BuyerImage> {
  const { url, width, height } = await callTikTokApiMultipart<BuyerImage>({
    path: '/customer_service/202309/images/upload',
    ...auth(connection),
    fieldName: 'data',
    fileName: contentType === 'image/png' ? 'packing.png' : 'packing.jpg',
    contentType,
    fileBuffer: photo,
  })
  return { url, width, height }
}

export async function sendBuyerMessage(
  connection: MarketplaceConnection,
  conversationId: string,
  message:
    | { type: 'TEXT'; content: { content: string } }
    | { type: 'IMAGE'; content: BuyerImage },
): Promise<string> {
  const { message_id } = await callTikTokApi<{ message_id: string }>({
    method: 'POST',
    path: `/customer_service/202606/conversations/${conversationId}/messages`,
    ...auth(connection),
    // TikTok wants `content` as a JSON *string*, not a nested object.
    body: { type: message.type, content: JSON.stringify(message.content) },
  })
  return message_id
}
