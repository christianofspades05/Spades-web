/**
 * Finds customers who should have received something and didn't, retries what
 * can safely be retried, and warns the store owner once per problem.
 *
 * Run every few minutes by /api/cron/sync-channels-pull-orders:
 *  - asks Shipmate which orders were packed (GET /api/pack-status);
 *  - resends TikTok and Shopee packing photos that didn't go out (sendPackingPhoto
 *    messages a buyer at most once, so retrying is safe);
 *  - keeps `delivery_problems` in step, and emails STORE_OWNER_EMAIL.
 *
 * Lazada buyers get no photo or video, so they're not checked.
 */
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { getErrorMessage } from '#/lib/utils/errors'
import { chunkArray } from '#/lib/utils/paginate'
import type { ChatMarketplace } from '#/server/integrations/marketplaces/packing-photo'
import type { OrderSource } from '#/types/entities'
import {
  isChatMarketplace,
  packingPhotoMode,
  sendPackingPhoto,
} from '#/server/integrations/marketplaces/packing-photo'

const MINUTE = 60_000
/** Uploads and the normal send get this long before anything is checked. */
const SETTLE_MS = 3 * MINUTE
/** A failed photo is retried on every run until it's this old. */
const RETRY_UNTIL_MS = 60 * MINUTE
/** ...and warned about once the first retries haven't fixed it. */
const PHOTO_WARN_MS = 10 * MINUTE
/** A video records until the next order is scanned, then uploads. */
const VIDEO_WARN_MS = 20 * MINUTE
/** One failed check can be a blip; two or three in a row is an outage. */
const CHECK_FAILED_WARN_MS = 12 * MINUTE
/** At most one warning email in this long; later problems wait for the next. */
const EMAIL_GAP_MS = 15 * MINUTE
const MAX_RETRIES_PER_RUN = 10

const PACKING_KINDS = [
  'no_photo',
  'photo_not_sent',
  'no_video',
  'video_not_emailed',
  'check_failed',
]
const CHECK_FAILED_KEY = 'check_failed'
const SKIPPED_STATUSES = new Set(['cancelled', 'refunded', 'failed'])

export interface PackStatus {
  orderId: string
  orderName: string | null
  packedAt: string
  photo: { at: string; contentType: string; url: string | null } | null
  videoAt: string | null
  sentAt: string | null
}

export interface PackedOrder extends PackStatus {
  orderNumber: string
  source: OrderSource
  status: string
  photoSent: boolean
  photoError: string | null
}

export interface Problem {
  key: string
  order_id: string | null
  kind: string
  message: string
}

type IsLive = (source: ChatMarketplace) => boolean

export function needsPhotoRetry(
  o: PackedOrder,
  now: number,
  isLive: IsLive,
): boolean {
  if (!isChatMarketplace(o.source) || !isLive(o.source)) return false
  if (o.photoSent || !o.photo?.url) return false
  if (SKIPPED_STATUSES.has(o.status)) return false
  const age = now - Date.parse(o.photo.at)
  return age >= SETTLE_MS && age <= RETRY_UNTIL_MS
}

export function findPackingProblems(
  orders: PackedOrder[],
  now: number,
  isLive: IsLive,
): Problem[] {
  return orders.flatMap((o) => {
    const problem = (kind: string, message: string): Problem[] => [
      { key: `${kind}:${o.orderId}`, order_id: o.orderId, kind, message },
    ]
    const age = (at: string) => now - Date.parse(at)
    if (SKIPPED_STATUSES.has(o.status)) return []

    if (isChatMarketplace(o.source)) {
      if (!isLive(o.source) || o.photoSent) return []
      const channel = o.source === 'shopee' ? 'Shopee' : 'TikTok'
      if (!o.photo) {
        return age(o.packedAt) > SETTLE_MS
          ? problem(
              'no_photo',
              `${o.orderNumber} (${channel}) was packed with no photo. Check the packing camera.`,
            )
          : []
      }
      return age(o.photo.at) > PHOTO_WARN_MS
        ? problem(
            'photo_not_sent',
            `${o.orderNumber} (${channel}): the photo was saved but not sent. ${o.photoError ?? 'Open the order in Shipmate and press Send.'}`,
          )
        : []
    }

    if (o.source === 'storefront') {
      if (o.sentAt) return []
      if (!o.videoAt) {
        return age(o.packedAt) > VIDEO_WARN_MS
          ? problem(
              'no_video',
              `${o.orderNumber} (website) was packed with no video, so nothing was emailed. Check the packing camera.`,
            )
          : []
      }
      return age(o.videoAt) > SETTLE_MS
        ? problem(
            'video_not_emailed',
            `${o.orderNumber} (website): the video was saved but not emailed. Open the order in Shipmate and press Send.`,
          )
        : []
    }
    return []
  })
}

async function fetchPackStatus(): Promise<{
  orders: PackStatus[]
  cameraOn: boolean
}> {
  const base = (process.env.SHIPMATE_APP_URL ?? '').trim().replace(/\/+$/, '')
  const res = await fetch(`${base}/api/pack-status?hours=24`, {
    headers: {
      Authorization: `Bearer ${process.env.SHIPMATE_API_SECRET ?? ''}`,
    },
    signal: AbortSignal.timeout(20_000),
  })
  const body = (await res.json().catch(() => null)) as {
    orders?: PackStatus[]
    cameraOn?: boolean
  } | null
  if (!res.ok || !Array.isArray(body?.orders)) {
    throw new Error(`Shipmate answered ${res.status}`)
  }
  return { orders: body.orders, cameraOn: body.cameraOn === true }
}

async function loadPackedOrders(packs: PackStatus[]): Promise<PackedOrder[]> {
  const admin = getSupabaseAdminClient()
  const byId = new Map(packs.map((p) => [p.orderId, p]))
  const result: PackedOrder[] = []
  for (const ids of chunkArray([...byId.keys()], 100)) {
    const [orders, messages] = await Promise.all([
      admin
        .from('orders')
        .select('id, order_number, source, status')
        .in('id', ids),
      admin
        .from('packing_photo_messages')
        .select('order_id, status, error')
        .in('order_id', ids),
    ])
    if (orders.error) throw orders.error
    if (messages.error) throw messages.error
    const messageByOrder = new Map(messages.data.map((m) => [m.order_id, m]))
    for (const o of orders.data) {
      const pack = byId.get(o.id)
      if (!pack) continue
      const message = messageByOrder.get(o.id)
      result.push({
        ...pack,
        orderNumber: o.order_number,
        source: o.source,
        status: o.status,
        photoSent: message?.status === 'sent',
        photoError: message?.error ?? null,
      })
    }
  }
  return result
}

async function retryPhoto(order: PackedOrder): Promise<void> {
  try {
    const res = await fetch(order.photo?.url ?? '', {
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) throw new Error(`Couldn't read the photo (${res.status}).`)
    const result = await sendPackingPhoto({
      orderId: order.orderId,
      photo: Buffer.from(await res.arrayBuffer()),
      contentType: order.photo?.contentType ?? 'image/jpeg',
      manual: false,
    })
    if (result.status === 'sent' || result.status === 'already_sent') {
      order.photoSent = true
    } else {
      order.photoError = result.reason
    }
  } catch (err) {
    order.photoError = getErrorMessage(err).slice(0, 300)
  }
}

/** Opens new problems and closes the ones that are no longer there. */
async function saveProblems(problems: Problem[], resolve: boolean) {
  const admin = getSupabaseAdminClient()
  if (problems.length > 0) {
    // first_seen_at and notified_at are left alone on a known problem.
    const { error } = await admin
      .from('delivery_problems')
      .upsert(problems.map((p) => ({ ...p, resolved_at: null })))
    if (error) throw error
  }
  if (!resolve) return
  const { data: open, error } = await admin
    .from('delivery_problems')
    .select('key')
    .is('resolved_at', null)
    .in('kind', PACKING_KINDS)
  if (error) throw error
  const current = new Set(problems.map((p) => p.key))
  const gone = open.map((r) => r.key).filter((k) => !current.has(k))
  for (const keys of chunkArray(gone, 50)) {
    const { error: resolveError } = await admin
      .from('delivery_problems')
      .update({ resolved_at: new Date().toISOString() })
      .in('key', keys)
    if (resolveError) throw resolveError
  }
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

async function notifyOwner(now: number): Promise<number> {
  const to = process.env.STORE_OWNER_EMAIL
  if (!to) return 0
  const admin = getSupabaseAdminClient()
  const { data: last, error: lastError } = await admin
    .from('delivery_problems')
    .select('notified_at')
    .not('notified_at', 'is', null)
    .order('notified_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (lastError) throw lastError
  if (last?.notified_at && now - Date.parse(last.notified_at) < EMAIL_GAP_MS) {
    return 0
  }

  const { data, error } = await admin
    .from('delivery_problems')
    .select('key, message, first_seen_at')
    .is('resolved_at', null)
    .is('notified_at', null)
    .order('first_seen_at')
    .limit(200)
  if (error) throw error
  const due = data.filter(
    (p) =>
      p.key !== CHECK_FAILED_KEY ||
      now - Date.parse(p.first_seen_at) >= CHECK_FAILED_WARN_MS,
  )
  if (due.length === 0) return 0

  const { sendEmail, withDisplayName } = await import('#/lib/email/resend')
  await sendEmail({
    to,
    subject:
      due.length === 1
        ? 'Warning: a customer message was not sent'
        : `Warning: ${due.length} customer messages were not sent`,
    from: withDisplayName(
      'Spades Official Alerts',
      process.env.RESEND_FROM_EMAIL_ORDERS,
    ),
    html: `<p>These need a look:</p><ul>${due
      .map((p) => `<li>${escapeHtml(p.message)}</li>`)
      .join(
        '',
      )}</ul><p><a href="${process.env.SITE_URL ?? ''}/admin">Open admin Home</a> to see what is still open.</p>`,
  })
  for (const keys of chunkArray(
    due.map((p) => p.key),
    50,
  )) {
    const { error: markError } = await admin
      .from('delivery_problems')
      .update({ notified_at: new Date(now).toISOString() })
      .in('key', keys)
    if (markError) throw markError
  }
  return due.length
}

export async function checkDeliveryProblems(): Promise<{
  packed: number
  retried: number
  problems: number
  notified: number
}> {
  let packed: PackedOrder[] = []
  let problems: Problem[] = []
  let retried = 0
  if (process.env.SHIPMATE_APP_URL) {
    try {
      const status = await fetchPackStatus()
      // With the packing camera switched off there is nothing to expect.
      packed = status.cameraOn ? await loadPackedOrders(status.orders) : []
      const isLive: IsLive = (source) => packingPhotoMode(source) === 'live'
      const retries = packed
        .filter((o) => needsPhotoRetry(o, Date.now(), isLive))
        .slice(0, MAX_RETRIES_PER_RUN)
      for (const order of retries) await retryPhoto(order)
      retried = retries.length
      problems = findPackingProblems(packed, Date.now(), isLive)
      await saveProblems(problems, true)
    } catch (err) {
      console.error('[delivery-problems] check failed', err)
      problems = [
        {
          key: CHECK_FAILED_KEY,
          order_id: null,
          kind: 'check_failed',
          message: `Can't check Shipmate for unsent packing photos and videos (${getErrorMessage(err).slice(0, 200)}).`,
        },
      ]
      await saveProblems(problems, false)
    }
  }
  const notified = await notifyOwner(Date.now())
  return {
    packed: packed.length,
    retried,
    problems: problems.length,
    notified,
  }
}
