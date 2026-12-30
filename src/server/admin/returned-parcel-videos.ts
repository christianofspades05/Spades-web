import { randomUUID } from 'node:crypto'
import { createServerFn } from '@tanstack/react-start'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import {
  RETURNED_PARCEL_VIDEO_BUCKET,
  RETURNED_PARCEL_VIDEO_RETENTION_DAYS,
} from '#/lib/admin/returned-items'
import {
  createReturnedParcelVideoUploadSchema,
  returnedParcelVideoIdSchema,
  saveReturnedParcelVideoSchema,
} from '#/lib/validation/admin/returned-items'
import { logStaffActivity } from './activity-log'

/**
 * Unboxing videos for returned parcels (migration 0165). The browser
 * records, then uploads straight to the private bucket with a signed upload
 * URL (file bytes never pass through a server function — Vercel's ~4.5 MB
 * request cap), then saves the row here. Watching goes through a
 * short-lived signed URL.
 */

// Same set that checks returned parcels.
const MANAGE_ROLES = ['super_admin', 'admin', 'manager', 'packer'] as const

type Admin = ReturnType<typeof getSupabaseAdminClient>

const EXTENSIONS = { 'video/webm': 'webm', 'video/mp4': 'mp4' } as const

export const createReturnedParcelVideoUpload = createServerFn({
  method: 'POST',
})
  .validator(createReturnedParcelVideoUploadSchema)
  .handler(async ({ data }) => {
    await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()
    const { data: order, error: orderError } = await admin
      .from('orders')
      .select('id')
      .eq('id', data.orderId)
      .maybeSingle()
    if (orderError) throw orderError
    if (!order) throw new Error('Order not found')

    const path = `${data.orderId}/${data.kind}-${randomUUID()}.${EXTENSIONS[data.mimeType]}`
    const { data: signed, error } = await admin.storage
      .from(RETURNED_PARCEL_VIDEO_BUCKET)
      .createSignedUploadUrl(path)
    if (error) throw error
    return { path, token: signed.token }
  })

export const saveReturnedParcelVideo = createServerFn({ method: 'POST' })
  .validator(saveReturnedParcelVideoSchema)
  .handler(async ({ data }) => {
    const staff = await requireStaff([...MANAGE_ROLES])
    const admin = getSupabaseAdminClient()
    // Only a path this order's upload URL could have produced.
    if (!data.path.startsWith(`${data.orderId}/${data.kind}-`)) {
      throw new Error('That video does not belong to this parcel')
    }
    const { data: row, error } = await admin
      .from('returned_parcel_videos')
      .insert({
        order_id: data.orderId,
        kind: data.kind,
        tracking_number: data.trackingNumber,
        storage_path: data.path,
        mime_type: data.mimeType,
        size_bytes: data.sizeBytes,
        duration_seconds: data.durationSeconds,
        started_at: data.startedAt,
        recorded_by: staff.id,
      })
      .select('id, duration_seconds, created_at')
      .single()
    if (error) throw error
    await logStaffActivity(
      staff,
      'returned_parcel.video_recorded',
      'order',
      data.orderId,
      {
        kind: data.kind,
        duration_seconds: data.durationSeconds,
        size_bytes: data.sizeBytes,
      },
    )
    return {
      id: row.id,
      durationSeconds: row.duration_seconds,
      createdAt: row.created_at,
      recordedByName: staff.full_name,
      deleted: false,
    }
  })

/** A link to watch / download the video, valid for an hour. */
export const getReturnedParcelVideoUrl = createServerFn({ method: 'POST' })
  .validator(returnedParcelVideoIdSchema)
  .handler(async ({ data }) => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const { data: row, error } = await admin
      .from('returned_parcel_videos')
      .select('storage_path, deleted_at')
      .eq('id', data.id)
      .maybeSingle()
    if (error) throw error
    if (!row) throw new Error('Video not found')
    if (row.deleted_at) {
      throw new Error(
        `This video was deleted after ${RETURNED_PARCEL_VIDEO_RETENTION_DAYS} days.`,
      )
    }
    const { data: signed, error: signError } = await admin.storage
      .from(RETURNED_PARCEL_VIDEO_BUCKET)
      .createSignedUrl(row.storage_path, 60 * 60)
    if (signError) throw signError
    return { url: signed.signedUrl }
  })

async function removeVideos(
  admin: Admin,
  rows: { id: string; storage_path: string }[],
) {
  if (rows.length === 0) return
  const { error: removeError } = await admin.storage
    .from(RETURNED_PARCEL_VIDEO_BUCKET)
    .remove(rows.map((r) => r.storage_path))
  if (removeError) throw removeError
  const { error: updateError } = await admin
    .from('returned_parcel_videos')
    .update({ deleted_at: new Date().toISOString() })
    .in(
      'id',
      rows.map((r) => r.id),
    )
  if (updateError) throw updateError
}

/** Videos are only needed as proof when something is wrong. A parcel
 *  whose items all came back fine loses its video once it has been checked
 *  that way for at least this long (time to fix a mis-tick first). */
const NOT_NEEDED_GRACE_MS = 60 * 60 * 1000

/**
 * Daily cron, two passes:
 *  1. Not needed: the parcel's items were all received (parcel outcome
 *     'received'), so there's no claim to prove. Missing / different /
 *     not yet checked parcels keep theirs.
 *  2. Expired: anything older than the retention period.
 * Batched so one run never sends a huge list to Storage or PostgREST.
 */
export async function deleteExpiredReturnedParcelVideos(
  admin: Admin,
): Promise<{ notNeeded: number; expired: number }> {
  const graceCutoff = new Date(Date.now() - NOT_NEEDED_GRACE_MS).toISOString()
  let notNeeded = 0
  // Live videos are few (about a month's returns), read them all.
  const live: {
    id: string
    order_id: string
    kind: string
    storage_path: string
  }[] = []
  for (let page = 0; page < 50; page++) {
    const { data, error } = await admin
      .from('returned_parcel_videos')
      .select('id, order_id, kind, storage_path')
      .is('deleted_at', null)
      .lt('created_at', graceCutoff)
      .order('created_at', { ascending: true })
      .range(page * 1000, page * 1000 + 999)
    if (error) throw error
    live.push(...data)
    if (data.length < 1000) break
  }
  const orderIds = Array.from(new Set(live.map((v) => v.order_id)))
  const allReceived = new Set<string>()
  for (let i = 0; i < orderIds.length; i += 200) {
    const { data, error } = await admin
      .from('returned_parcel_checks')
      .select('order_id, kind, outcome, checked_at')
      .in('order_id', orderIds.slice(i, i + 200))
      .eq('outcome', 'received')
    if (error) throw error
    for (const c of data) {
      if (c.checked_at && c.checked_at < graceCutoff) {
        allReceived.add(`${c.kind}:${c.order_id}`)
      }
    }
  }
  const notNeededRows = live.filter((v) =>
    allReceived.has(`${v.kind}:${v.order_id}`),
  )
  for (let i = 0; i < notNeededRows.length; i += 100) {
    const batch = notNeededRows.slice(i, i + 100)
    await removeVideos(admin, batch)
    notNeeded += batch.length
  }

  const cutoff = new Date(
    Date.now() - RETURNED_PARCEL_VIDEO_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString()
  let expired = 0
  // At most 20 batches a run (2,000 videos); the rest go the next day.
  for (let batch = 0; batch < 20; batch++) {
    const { data: rows, error } = await admin
      .from('returned_parcel_videos')
      .select('id, storage_path')
      .is('deleted_at', null)
      .lt('created_at', cutoff)
      .order('created_at', { ascending: true })
      .limit(100)
    if (error) throw error
    if (rows.length === 0) break
    await removeVideos(admin, rows)
    expired += rows.length
    if (rows.length < 100) break
  }
  return { notNeeded, expired }
}
