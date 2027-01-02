/**
 * Shopee buyer chat (Open Platform `sellerchat`). Send-only, like
 * tiktok-shop/customer-service.ts: used to give a buyer the packing photo of
 * their own order. Buyer messages are never read or stored; staff answer
 * replies in Seller Centre.
 *
 * Checked live on 2027-01-02: this app may use sellerchat, upload_image takes
 * the file as `file` and returns `url`, and get_order_detail returns
 * buyer_user_id when asked. send_message refuses the first message to a buyer
 * (`first_chat_without_order_info`) unless source_content names their order.
 */
import { callShopeeApi, callShopeeApiMultipart } from './client'
import type { MarketplaceConnection } from '#/types/entities'

function auth(connection: MarketplaceConnection) {
  if (!connection.access_token_encrypted || !connection.external_shop_id) {
    throw new Error('Shopee connection has no access token or shop id.')
  }
  return {
    accessToken: connection.access_token_encrypted,
    shopId: connection.external_shop_id,
  }
}

/** The order's buyer, as the chat API addresses them. */
export async function findBuyerUserId(
  connection: MarketplaceConnection,
  orderSn: string,
): Promise<number> {
  const { order_list } = await callShopeeApi<{
    order_list?: { order_sn: string; buyer_user_id?: number }[]
  }>({
    method: 'GET',
    path: '/api/v2/order/get_order_detail',
    ...auth(connection),
    query: {
      order_sn_list: orderSn,
      response_optional_fields: 'buyer_user_id',
    },
  })
  const buyerUserId = order_list?.find(
    (o) => o.order_sn === orderSn,
  )?.buyer_user_id
  if (!buyerUserId) {
    throw new Error('Shopee did not return a buyer for this order.')
  }
  return buyerUserId
}

export async function uploadChatImage(
  connection: MarketplaceConnection,
  photo: Buffer,
  contentType: string,
): Promise<string> {
  const { url } = await callShopeeApiMultipart<{ url?: string }>({
    path: '/api/v2/sellerchat/upload_image',
    ...auth(connection),
    fieldName: 'file',
    fileName: contentType === 'image/png' ? 'packing.png' : 'packing.jpg',
    contentType,
    fileBuffer: photo,
  })
  if (!url) throw new Error('Shopee did not return the uploaded photo.')
  return url
}

export async function sendChatMessage(
  connection: MarketplaceConnection,
  buyerUserId: number,
  orderSn: string,
  message:
    | { message_type: 'text'; content: { text: string } }
    | { message_type: 'image'; content: { image_url: string } },
): Promise<string> {
  const { message_id } = await callShopeeApi<{ message_id: string | number }>({
    method: 'POST',
    path: '/api/v2/sellerchat/send_message',
    ...auth(connection),
    body: {
      to_id: buyerUserId,
      ...message,
      source_content: { order_sn: orderSn },
    },
  })
  return String(message_id)
}
