/**
 * Customer "Upload your fit" flow for product pages.
 *
 * 1. createFitUploadUrls — issues short-lived signed upload URLs into the
 *    PRIVATE community-fit-uploads bucket (raw/<uuid>.<ext>). Photos go
 *    browser → Storage directly, never base64 through a server function.
 * 2. submitFitUpload — validates everything again, enforces the honeypot,
 *    consent and daily rate limits, then re-encodes each photo with sharp
 *    (auto-rotate, max 1600px, WebP; sharp drops EXIF/GPS metadata by
 *    default) into processed/<uuid>.webp, deletes the raw files, and
 *    inserts a status 'pending' community_fits row linked to the product.
 *
 * Nothing here is publicly visible until staff approve it in admin (see
 * server/admin/community-fits.ts approveCommunityFits, which copies the
 * processed photo into the public community-fits bucket).
 */
import { createHash, randomUUID } from 'node:crypto'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeader } from '@tanstack/react-start/server'
import sharp from 'sharp'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { getCurrentCustomer } from '#/lib/auth/session'
import {
  FIT_UPLOADS_PER_EMAIL_PER_DAY,
  FIT_UPLOADS_PER_IP_PER_DAY,
  createFitUploadUrlsSchema,
  submitFitUploadSchema,
} from '#/lib/validation/community-fit-upload'
import type { OrderStatus } from '#/types/database.types'

export const FIT_UPLOAD_BUCKET = 'community-fit-uploads'
/** image_url prefix for a photo still in the private bucket (pending or
 *  rejected) — replaced with a public URL on approval. */
export const PRIVATE_FIT_IMAGE_PREFIX = `${FIT_UPLOAD_BUCKET}/`

const MAX_DIMENSION = 1600
const DAY_MS = 24 * 60 * 60 * 1000
const EXTENSION_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
}
/** Formats sharp may report for a real photo — anything else (a renamed
 *  PDF, SVG, GIF…) is rejected by content, not by file name. */
const ALLOWED_SNIFFED_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif'])
/** Order states that count as "bought it" for the verified-buyer badge. */
const BOUGHT_STATUSES: OrderStatus[] = [
  'paid',
  'processing',
  'packed',
  'shipped',
  'delivered',
]

type AdminClient = ReturnType<typeof getSupabaseAdminClient>

function clientIpHash(): string | null {
  const forwarded = getRequestHeader('x-forwarded-for')
  const ip =
    forwarded?.split(',')[0]?.trim() || getRequestHeader('x-real-ip') || null
  if (!ip) return null
  return createHash('sha256').update(`community-fits:${ip}`).digest('hex')
}

async function countRecentUploads(
  admin: AdminClient,
  column: 'uploader_ip_hash' | 'uploader_email',
  value: string,
): Promise<number> {
  const since = new Date(Date.now() - DAY_MS).toISOString()
  let query = admin
    .from('community_fits')
    .select('id', { count: 'exact', head: true })
    .eq('source', 'customer_upload')
    .gte('created_at', since)
  query =
    column === 'uploader_email'
      ? query.ilike('uploader_email', value)
      : query.eq('uploader_ip_hash', value)
  const { count, error } = await query
  if (error) throw error
  return count ?? 0
}

const TOO_MANY_UPLOADS =
  'You’ve shared a lot of fits today — please try again tomorrow.'

async function assertActiveProduct(
  admin: AdminClient,
  productId: string,
): Promise<{ id: string; slug: string; name: string }> {
  const { data, error } = await admin
    .from('products')
    .select('id, slug, name, status')
    .eq('id', productId)
    .maybeSingle()
  if (error) throw error
  if (!data || data.status !== 'active') {
    throw new Error('This product isn’t available for photo uploads.')
  }
  return data
}

export const createFitUploadUrls = createServerFn({ method: 'POST' })
  .validator(createFitUploadUrlsSchema)
  .handler(
    async ({
      data,
    }): Promise<{ uploads: { path: string; token: string }[] }> => {
      const admin = getSupabaseAdminClient()
      await assertActiveProduct(admin, data.productId)

      const ipHash = clientIpHash()
      if (
        ipHash &&
        (await countRecentUploads(admin, 'uploader_ip_hash', ipHash)) >=
          FIT_UPLOADS_PER_IP_PER_DAY
      ) {
        throw new Error(TOO_MANY_UPLOADS)
      }

      const uploads = await Promise.all(
        data.files.map(async (file) => {
          const path = `raw/${randomUUID()}.${EXTENSION_BY_TYPE[file.type]}`
          const { data: signed, error } = await admin.storage
            .from(FIT_UPLOAD_BUCKET)
            .createSignedUploadUrl(path)
          if (error) throw error
          return { path, token: signed.token }
        }),
      )
      return { uploads }
    },
  )

/** Re-encodes one raw upload: rejects non-images by content, auto-rotates
 *  from EXIF, caps at 1600px, writes WebP. sharp only copies metadata when
 *  .withMetadata() is called, so EXIF/GPS never reaches the output. */
async function processPhoto(
  admin: AdminClient,
  rawPath: string,
): Promise<string> {
  const { data: blob, error } = await admin.storage
    .from(FIT_UPLOAD_BUCKET)
    .download(rawPath)
  if (error) throw new Error('One of your photos didn’t finish uploading.')
  const input = Buffer.from(await blob.arrayBuffer())

  let output: Buffer
  try {
    const meta = await sharp(input).metadata()
    if (!ALLOWED_SNIFFED_FORMATS.has(meta.format)) {
      throw new Error('unsupported')
    }
    output = await sharp(input)
      .rotate()
      .resize(MAX_DIMENSION, MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer()
  } catch {
    throw new Error(
      'We couldn’t read one of your photos — please upload a JPG or PNG.',
    )
  }

  const processedPath = `processed/${randomUUID()}.webp`
  const { error: uploadError } = await admin.storage
    .from(FIT_UPLOAD_BUCKET)
    .upload(processedPath, output, { contentType: 'image/webp' })
  if (uploadError) throw uploadError
  return processedPath
}

/** Verified buyer = this email (or the signed-in customer) has a paid,
 *  non-cancelled order containing any variant of this product. */
async function findQualifyingOrder(
  admin: AdminClient,
  productId: string,
  customerIds: string[],
): Promise<string | null> {
  if (customerIds.length === 0) return null
  const { data: orders, error } = await admin
    .from('orders')
    .select('id')
    .in('customer_id', customerIds)
    .in('status', BOUGHT_STATUSES)
    .order('created_at', { ascending: false })
    .limit(50)
  if (error) throw error
  if (orders.length === 0) return null

  const { data: variants, error: variantsError } = await admin
    .from('product_variants')
    .select('id')
    .eq('product_id', productId)
  if (variantsError) throw variantsError
  if (variants.length === 0) return null

  const { data: items, error: itemsError } = await admin
    .from('order_items')
    .select('order_id')
    .in(
      'order_id',
      orders.map((o) => o.id),
    )
    .in(
      'variant_id',
      variants.map((v) => v.id),
    )
    .limit(1)
  if (itemsError) throw itemsError
  return items[0]?.order_id ?? null
}

export const submitFitUpload = createServerFn({ method: 'POST' })
  .validator(submitFitUploadSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    // Honeypot filled → a bot. Same success response, nothing saved.
    if (data.website) return { ok: true }

    const admin = getSupabaseAdminClient()
    await assertActiveProduct(admin, data.productId)

    const ipHash = clientIpHash()
    const [byEmail, byIp] = await Promise.all([
      countRecentUploads(admin, 'uploader_email', data.email),
      ipHash
        ? countRecentUploads(admin, 'uploader_ip_hash', ipHash)
        : Promise.resolve(0),
    ])
    if (
      byEmail >= FIT_UPLOADS_PER_EMAIL_PER_DAY ||
      byIp >= FIT_UPLOADS_PER_IP_PER_DAY
    ) {
      throw new Error(TOO_MANY_UPLOADS)
    }

    const processedPaths: string[] = []
    try {
      for (const path of data.paths) {
        processedPaths.push(await processPhoto(admin, path))
      }
    } catch (err) {
      if (processedPaths.length > 0) {
        await admin.storage.from(FIT_UPLOAD_BUCKET).remove(processedPaths)
      }
      throw err
    } finally {
      // Raw originals (with their metadata) are never kept.
      await admin.storage.from(FIT_UPLOAD_BUCKET).remove(data.paths)
    }

    // Signed-in customer, plus any customer row with this email (customers'
    // email key is case-insensitive, so ilike — never eq).
    const signedIn = await getCurrentCustomer()
    const { data: byEmailCustomers, error: customerError } = await admin
      .from('customers')
      .select('id')
      .ilike('email', data.email)
      .limit(1)
    if (customerError) throw customerError
    const emailCustomerId =
      byEmailCustomers.length > 0 ? byEmailCustomers[0].id : null
    const customerIds = [
      ...new Set(
        [signedIn?.id, emailCustomerId].filter((id): id is string =>
          Boolean(id),
        ),
      ),
    ]
    const orderId = await findQualifyingOrder(
      admin,
      data.productId,
      customerIds,
    )

    const [cover, ...extra] = processedPaths.map(
      (p) => `${PRIVATE_FIT_IMAGE_PREFIX}${p}`,
    )
    const { data: fit, error } = await admin
      .from('community_fits')
      .insert({
        source: 'customer_upload',
        status: 'pending',
        is_active: true,
        image_url: cover,
        extra_image_urls: extra,
        handle: data.handle || null,
        uploader_name: data.name || null,
        uploader_email: data.email,
        uploader_ip_hash: ipHash,
        customer_id: signedIn?.id ?? emailCustomerId,
        order_id: orderId,
        verified_buyer: orderId !== null,
        height_cm: data.heightCm,
        weight_kg: data.weightKg ?? null,
        body_type: data.bodyType ?? null,
        size_worn: data.sizeWorn,
        fit_feedback: data.fitFeedback,
        caption: data.caption || null,
        consent_at: new Date().toISOString(),
      })
      .select('id')
      .single()
    if (error) {
      await admin.storage.from(FIT_UPLOAD_BUCKET).remove(processedPaths)
      throw error
    }

    const { error: linkError } = await admin
      .from('community_fit_products')
      .insert({ fit_id: fit.id, product_id: data.productId, sort_order: 0 })
    if (linkError) throw linkError

    return { ok: true }
  })
