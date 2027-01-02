/**
 * Sends a TikTok Shop or Shopee buyer the photo of their packed order, in the
 * marketplace's own chat, once per order. Called by
 * /api/shipmate/packing-photo.
 *
 * TIKTOK_PACKING_PHOTO_MODE / SHOPEE_PACKING_PHOTO_MODE:
 *   off (default) — nothing is ever sent
 *   test          — only when staff press Send on that order in Shipmate
 *   live          — also automatically when an order finishes packing
 */
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { getErrorMessage } from '#/lib/utils/errors'
import type { MarketplaceConnection, OrderSource } from '#/types/entities'
import {
  findBuyerUserId,
  sendChatMessage,
  uploadChatImage,
} from './shopee/customer-service'
import { ensureFreshConnection } from './sync-engine'
import {
  openBuyerConversation,
  sendBuyerMessage,
  uploadBuyerImage,
} from './tiktok-shop/customer-service'

export const PACKING_PHOTO_TEXT =
  "Hi! Your Spades order is packed and ready to ship. Here's a photo of your items. Please message us here if anything looks wrong."

export type PackingPhotoMode = 'off' | 'test' | 'live'

export type PackingPhotoResult =
  | { status: 'sent' }
  | { status: 'already_sent' }
  | { status: 'held'; reason: string }
  | { status: 'failed'; reason: string }

export type ChatMarketplace = 'tiktok_shop' | 'shopee'

const LABELS: Record<ChatMarketplace, string> = {
  tiktok_shop: 'TikTok',
  shopee: 'Shopee',
}

export function isChatMarketplace(
  source: OrderSource,
): source is ChatMarketplace {
  return source === 'tiktok_shop' || source === 'shopee'
}

/** One marketplace's chat. Each send returns the message id. */
interface BuyerChat {
  sendText: (text: string) => Promise<string>
  sendImage: () => Promise<string>
}

/** Uploads the photo (unless it was already sent) and finds the buyer, all
 *  before anything is sent: a bad photo must never leave the buyer with a
 *  "here's a photo" message and no photo. */
const openChat: Record<
  ChatMarketplace,
  (
    connection: MarketplaceConnection,
    externalOrderId: string,
    photo: { data: Buffer; contentType: string } | null,
  ) => Promise<BuyerChat>
> = {
  tiktok_shop: async (connection, externalOrderId, photo) => {
    const image =
      photo &&
      (await uploadBuyerImage(connection, photo.data, photo.contentType))
    const chatId = await openBuyerConversation(connection, externalOrderId)
    return {
      sendText: (text) =>
        sendBuyerMessage(connection, chatId, {
          type: 'TEXT',
          content: { content: text },
        }),
      sendImage: () => {
        if (!image) throw new Error('No photo to send.')
        return sendBuyerMessage(connection, chatId, {
          type: 'IMAGE',
          content: image,
        })
      },
    }
  },
  shopee: async (connection, externalOrderId, photo) => {
    const imageUrl =
      photo &&
      (await uploadChatImage(connection, photo.data, photo.contentType))
    const buyerId = await findBuyerUserId(connection, externalOrderId)
    return {
      sendText: (text) =>
        sendChatMessage(connection, buyerId, externalOrderId, {
          message_type: 'text',
          content: { text },
        }),
      sendImage: () => {
        if (!imageUrl) throw new Error('No photo to send.')
        return sendChatMessage(connection, buyerId, externalOrderId, {
          message_type: 'image',
          content: { image_url: imageUrl },
        })
      },
    }
  },
}

/** A 'sending' row older than this was cut off mid-send and may be retried. */
const STALE_SENDING_MS = 2 * 60 * 1000

const UNSENDABLE_STATUSES = new Set(['cancelled', 'refunded', 'failed'])

export function packingPhotoMode(source: ChatMarketplace): PackingPhotoMode {
  const value =
    source === 'shopee'
      ? process.env.SHOPEE_PACKING_PHOTO_MODE
      : process.env.TIKTOK_PACKING_PHOTO_MODE
  const raw = (value ?? '').trim().toLowerCase()
  return raw === 'test' || raw === 'live' ? raw : 'off'
}

interface Claim {
  text_message_id: string | null
  image_message_id: string | null
}

/** Takes the order's one send slot, or says why it can't be taken. */
async function claimSend(
  orderId: string,
): Promise<{ claim: Claim } | { result: PackingPhotoResult }> {
  const admin = getSupabaseAdminClient()
  const now = new Date()
  const { error: insertError } = await admin
    .from('packing_photo_messages')
    .insert({ order_id: orderId, status: 'sending' })
  if (!insertError) {
    return { claim: { text_message_id: null, image_message_id: null } }
  }
  if (insertError.code !== '23505') throw insertError

  // Already tried: only a failed or cut-off attempt can be taken over, and
  // the filter makes that atomic between two stations.
  const staleBefore = new Date(now.getTime() - STALE_SENDING_MS).toISOString()
  const { data: retaken, error: retakeError } = await admin
    .from('packing_photo_messages')
    .update({ status: 'sending', error: null, attempted_at: now.toISOString() })
    .eq('order_id', orderId)
    .or(
      `status.eq.failed,and(status.eq.sending,attempted_at.lt.${staleBefore})`,
    )
    .select('text_message_id, image_message_id')
  if (retakeError) throw retakeError
  if (retaken.length > 0) return { claim: retaken[0] }

  const { data: current, error: currentError } = await admin
    .from('packing_photo_messages')
    .select('status')
    .eq('order_id', orderId)
    .maybeSingle()
  if (currentError) throw currentError
  return {
    result:
      current?.status === 'sent'
        ? { status: 'already_sent' }
        : { status: 'held', reason: 'This photo is already being sent.' },
  }
}

export async function sendPackingPhoto(input: {
  orderId: string
  photo: Buffer
  contentType: string
  /** Staff pressed Send for this order (the only way to send in test mode). */
  manual: boolean
}): Promise<PackingPhotoResult> {
  const admin = getSupabaseAdminClient()
  const { data: order, error: orderError } = await admin
    .from('orders')
    .select('id, source, status, external_order_id')
    .eq('id', input.orderId)
    .maybeSingle()
  if (orderError) throw orderError
  if (!order) return { status: 'held', reason: 'Order not found.' }
  if (!isChatMarketplace(order.source) || !order.external_order_id) {
    return { status: 'held', reason: 'Not a TikTok Shop or Shopee order.' }
  }
  const marketplace = order.source
  const label = LABELS[marketplace]
  const mode = packingPhotoMode(marketplace)
  if (mode === 'off') {
    return { status: 'held', reason: `${label} packing photos are turned off.` }
  }
  if (mode === 'test' && !input.manual) {
    return {
      status: 'held',
      reason: 'Test mode: press Send to message this buyer.',
    }
  }
  if (UNSENDABLE_STATUSES.has(order.status)) {
    return { status: 'held', reason: `This order is ${order.status}.` }
  }

  const taken = await claimSend(order.id)
  if ('result' in taken) return taken.result
  const { claim } = taken

  async function save(changes: {
    status?: 'sent' | 'failed'
    text_message_id?: string
    image_message_id?: string
    error?: string
    sent_at?: string
  }) {
    const { error } = await admin
      .from('packing_photo_messages')
      .update(changes)
      .eq('order_id', input.orderId)
    if (error) throw error
  }

  try {
    const { data: connection, error: connectionError } = await admin
      .from('marketplace_connections')
      .select('*')
      .eq('marketplace', marketplace)
      .eq('status', 'active')
      .maybeSingle()
    if (connectionError) throw connectionError
    if (!connection) throw new Error(`${label} is not connected.`)
    const fresh = await ensureFreshConnection(connection)

    const chat = await openChat[marketplace](
      fresh,
      order.external_order_id,
      claim.image_message_id
        ? null
        : { data: input.photo, contentType: input.contentType },
    )
    if (!claim.text_message_id) {
      await save({ text_message_id: await chat.sendText(PACKING_PHOTO_TEXT) })
    }
    if (!claim.image_message_id) {
      await save({ image_message_id: await chat.sendImage() })
    }
    await save({ status: 'sent', sent_at: new Date().toISOString() })
  } catch (err) {
    const reason = getErrorMessage(err).slice(0, 500)
    await save({ status: 'failed', error: reason })
    await admin.from('sync_logs').insert({
      marketplace,
      operation: 'send_packing_photo',
      status: 'failed',
      detail: { orderId: order.id },
      error_message: reason,
    })
    return { status: 'failed', reason }
  }

  await admin.from('sync_logs').insert({
    marketplace,
    operation: 'send_packing_photo',
    status: 'success',
    detail: { orderId: order.id, manual: input.manual },
    error_message: null,
  })
  return { status: 'sent' }
}
