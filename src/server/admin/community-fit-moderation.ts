/**
 * Admin moderation of customer photo uploads (Marketing → Community Fits →
 * Pending / Approved / Rejected tabs), plus the approval reward settings.
 *
 * Approving moves a photo from the private community-fit-uploads bucket
 * into the public community-fits bucket and flips status to 'approved' —
 * only then can the storefront read it (RLS). The reward (email + single-
 * use voucher) is claimed with a conditional update on reward_sent_at, so
 * it goes out at most once per upload no matter how often it's approved.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import sharp from 'sharp'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { sendEmail, withDisplayName } from '#/lib/email/resend'
import { renderEmailBlocks } from '#/lib/email/blocks'
import type { EmailBlock } from '#/types/database.types'
import {
  FIT_REJECT_REASONS,
  FIT_REJECT_REASON_LABELS,
} from '#/lib/validation/community-fit-upload'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { invalidateCommunityFitsCache } from '#/server/storefront/community-fits'
import {
  FIT_UPLOAD_BUCKET,
  PRIVATE_FIT_IMAGE_PREFIX,
} from '#/server/storefront/fit-uploads'
import { logStaffActivity } from './activity-log'
import type { StaffRole, StaffUser } from '#/types/entities'

const MANAGE_ROLES: StaffRole[] = ['super_admin', 'admin', 'manager']
const PUBLIC_BUCKET = 'community-fits'

type AdminClient = ReturnType<typeof getSupabaseAdminClient>

export interface FitRewardSettings {
  enabled: boolean
  amountCents: number
  minSpendCents: number
  validDays: number
}

/** Also used by the review-request email cron. */
export async function loadFitRewardSettings(
  admin: AdminClient,
): Promise<FitRewardSettings> {
  const { data, error } = await admin
    .from('community_fit_reward_settings')
    .select('enabled, amount_cents, min_spend_cents, valid_days')
    .maybeSingle()
  if (error) throw error
  return {
    enabled: data?.enabled ?? false,
    amountCents: data?.amount_cents ?? 5000,
    minSpendCents: data?.min_spend_cents ?? 100000,
    validDays: data?.valid_days ?? 30,
  }
}

export const getFitRewardSettings = createServerFn({ method: 'GET' }).handler(
  async (): Promise<FitRewardSettings> => {
    await requireStaff()
    return loadFitRewardSettings(getSupabaseAdminClient())
  },
)

export const updateFitRewardSettings = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      enabled: z.boolean(),
      amountPesos: z.number().int().min(1).max(10000),
      minSpendPesos: z.number().int().min(0).max(1_000_000),
      validDays: z.number().int().min(1).max(365),
    }),
  )
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()
    const row = {
      id: true,
      enabled: data.enabled,
      amount_cents: data.amountPesos * 100,
      min_spend_cents: data.minSpendPesos * 100,
      valid_days: data.validDays,
      updated_at: new Date().toISOString(),
    }
    const { error } = await admin
      .from('community_fit_reward_settings')
      .upsert(row)
    if (error) throw error
    await logStaffActivity(
      staff,
      'community_fit.reward_settings',
      'community_fit_reward_settings',
      null,
      row,
    )
    return { ok: true }
  })

export const countPendingCommunityFits = createServerFn({
  method: 'GET',
}).handler(async (): Promise<{ count: number }> => {
  await requireStaff()
  const { count, error } = await getSupabaseAdminClient()
    .from('community_fits')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')
  if (error) throw error
  return { count: count ?? 0 }
})

/** Copies one private-bucket photo into the public bucket and returns its
 *  public URL; public URLs pass straight through. */
async function publishPhoto(admin: AdminClient, url: string): Promise<string> {
  if (!url.startsWith(PRIVATE_FIT_IMAGE_PREFIX)) return url
  const path = url.slice(PRIVATE_FIT_IMAGE_PREFIX.length)
  const { data: blob, error } = await admin.storage
    .from(FIT_UPLOAD_BUCKET)
    .download(path)
  if (error) throw error
  const publicPath = `uploads/${randomUUID()}.webp`
  const { error: uploadError } = await admin.storage
    .from(PUBLIC_BUCKET)
    .upload(publicPath, Buffer.from(await blob.arrayBuffer()), {
      contentType: 'image/webp',
    })
  if (uploadError) throw uploadError
  await admin.storage.from(FIT_UPLOAD_BUCKET).remove([path])
  return admin.storage.from(PUBLIC_BUCKET).getPublicUrl(publicPath).data
    .publicUrl
}

async function firstTaggedProduct(
  admin: AdminClient,
  fitId: string,
): Promise<{ name: string; slug: string } | null> {
  const { data: link, error } = await admin
    .from('community_fit_products')
    .select('product_id')
    .eq('fit_id', fitId)
    .order('sort_order', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  if (!link) return null
  const { data: product, error: productError } = await admin
    .from('products')
    .select('name, slug')
    .eq('id', link.product_id)
    .maybeSingle()
  if (productError) throw productError
  return product
}

function siteUrl(): string {
  return process.env.SITE_URL ?? 'https://www.spades-official.com'
}

/**
 * Claims the reward (reward_sent_at is null → now) so it can never go out
 * twice, mints the voucher if rewards are on, and sends "Your fit is live!".
 * A failed send releases the claim so a later re-approve can retry.
 */
async function sendApprovalReward(
  admin: AdminClient,
  fitId: string,
): Promise<'sent' | 'skipped'> {
  const { data: claimed, error } = await admin
    .from('community_fits')
    .update({ reward_sent_at: new Date().toISOString() })
    .eq('id', fitId)
    .eq('source', 'customer_upload')
    .is('reward_sent_at', null)
    .not('uploader_email', 'is', null)
    .select('id, uploader_email, uploader_name')
    .maybeSingle()
  if (error) throw error
  if (!claimed?.uploader_email) return 'skipped'

  let discountId: string | null = null
  try {
    const settings = await loadFitRewardSettings(admin)
    const product = await firstTaggedProduct(admin, fitId)
    const productUrl = product
      ? `${siteUrl()}/products/${product.slug}`
      : siteUrl()

    let discount: {
      code: string
      type: 'fixed_amount'
      value: number
      endsAt: string
    } | null = null
    if (settings.enabled) {
      const code = `FIT-${randomBytes(3).toString('hex').toUpperCase()}`
      const endsAt = new Date(
        Date.now() + settings.validDays * 24 * 60 * 60 * 1000,
      ).toISOString()
      const { data: minted, error: mintError } = await admin
        .from('discounts')
        .insert({
          kind: 'code',
          scope: 'all',
          title: 'Community Fit reward',
          code,
          type: 'fixed_amount',
          value: settings.amountCents,
          min_subtotal_cents: settings.minSpendCents,
          max_uses: 1,
          max_uses_per_customer: 1,
          is_active: true,
          ends_at: endsAt,
        })
        .select('id')
        .single()
      if (mintError) throw mintError
      discountId = minted.id
      discount = {
        code,
        type: 'fixed_amount',
        value: settings.amountCents,
        endsAt,
      }
    }

    const firstName = claimed.uploader_name?.trim().split(/\s+/)[0]
    const blocks: EmailBlock[] = [
      { type: 'heading', text: 'Your fit is live! 🔥' },
      {
        type: 'text',
        text: `${firstName ? `Hi ${firstName}, thanks` : 'Thanks'} for sharing your fit${product ? ` in the ${product.name}` : ''}. It's now on our website, helping other shoppers pick their size.`,
      },
      { type: 'button', buttonLabel: 'See your fit', buttonUrl: productUrl },
      ...(discount
        ? ([
            {
              type: 'text',
              text: `As a thank-you, here's ${formatCentsAsPHP(discount.value)} off your next order${settings.minSpendCents > 0 ? ` (min. spend ${formatCentsAsPHP(settings.minSpendCents)})` : ''}. Single use.`,
            },
            { type: 'discount_code' },
          ] satisfies EmailBlock[])
        : []),
    ]

    await sendEmail({
      to: claimed.uploader_email,
      subject: 'Your fit is live on Spades! 🔥',
      from: withDisplayName('Spades Official', process.env.RESEND_FROM_EMAIL),
      html: renderEmailBlocks(blocks, { discount }),
    })

    if (discountId) {
      await admin
        .from('community_fits')
        .update({ reward_discount_id: discountId })
        .eq('id', fitId)
    }
    return 'sent'
  } catch (err) {
    // Release the claim (and retire an unsent voucher) so a re-approve can
    // retry cleanly.
    await admin
      .from('community_fits')
      .update({ reward_sent_at: null })
      .eq('id', fitId)
    if (discountId) {
      await admin
        .from('discounts')
        .update({ is_active: false })
        .eq('id', discountId)
    }
    throw err
  }
}

async function approveOne(
  admin: AdminClient,
  staff: StaffUser,
  fitId: string,
): Promise<{ id: string; reward: 'sent' | 'skipped' | 'failed' }> {
  const { data: fit, error } = await admin
    .from('community_fits')
    .select('id, status, image_url, extra_image_urls, source')
    .eq('id', fitId)
    .single()
  if (error) throw error

  const imageUrl = await publishPhoto(admin, fit.image_url)
  const extra = await Promise.all(
    fit.extra_image_urls.map((u) => publishPhoto(admin, u)),
  )
  const { error: updateError } = await admin
    .from('community_fits')
    .update({
      status: 'approved',
      is_active: true,
      image_url: imageUrl,
      extra_image_urls: extra,
      rejected_reason: null,
      approved_by: staff.id,
      approved_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', fitId)
  if (updateError) throw updateError

  await logStaffActivity(
    staff,
    'community_fit.approve',
    'community_fits',
    fitId,
  )

  let reward: 'sent' | 'skipped' | 'failed' = 'skipped'
  try {
    reward = await sendApprovalReward(admin, fitId)
  } catch (err) {
    console.error('Community fit reward failed:', err)
    reward = 'failed'
  }
  return { id: fitId, reward }
}

export const approveCommunityFits = createServerFn({ method: 'POST' })
  .validator(z.object({ ids: z.array(z.string().uuid()).min(1).max(50) }))
  .handler(
    async ({
      data,
    }): Promise<{ id: string; reward: 'sent' | 'skipped' | 'failed' }[]> => {
      const staff = await requireStaff(MANAGE_ROLES)
      const admin = getSupabaseAdminClient()
      const results = []
      for (const id of data.ids) {
        results.push(await approveOne(admin, staff, id))
      }
      await invalidateCommunityFitsCache()
      return results
    },
  )

export const rejectCommunityFit = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      id: z.string().uuid(),
      reason: z.enum(FIT_REJECT_REASONS),
      notify: z.boolean(),
    }),
  )
  .handler(async ({ data }): Promise<{ ok: true; emailed: boolean }> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()
    const { data: fit, error } = await admin
      .from('community_fits')
      .update({
        status: 'rejected',
        rejected_reason: data.reason,
        updated_at: new Date().toISOString(),
      })
      .eq('id', data.id)
      .select('id, source, uploader_email, uploader_name')
      .single()
    if (error) throw error
    await invalidateCommunityFitsCache()
    await logStaffActivity(
      staff,
      'community_fit.reject',
      'community_fits',
      data.id,
      { reason: data.reason, notify: data.notify },
    )

    let emailed = false
    if (data.notify && fit.source === 'customer_upload' && fit.uploader_email) {
      const firstName = fit.uploader_name?.trim().split(/\s+/)[0]
      await sendEmail({
        to: fit.uploader_email,
        subject: 'About your Spades fit photo',
        from: withDisplayName('Spades Official', process.env.RESEND_FROM_EMAIL),
        html: renderEmailBlocks([
          { type: 'heading', text: 'Thanks for sharing your fit' },
          {
            type: 'text',
            text: `${firstName ? `Hi ${firstName}, we` : 'We'} really appreciate you sending us a photo. Unfortunately we couldn't add it to our website this time: ${FIT_REJECT_REASON_LABELS[data.reason]}.`,
          },
          {
            type: 'text',
            text: "You're welcome to upload another one from the product page anytime. 🙏",
          },
        ]),
      })
      emailed = true
    }
    return { ok: true, emailed }
  })

export const setCommunityFitFeatured = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string().uuid(), featured: z.boolean() }))
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()
    const { error } = await admin
      .from('community_fits')
      .update({ featured: data.featured, updated_at: new Date().toISOString() })
      .eq('id', data.id)
    if (error) throw error
    await invalidateCommunityFitsCache()
    await logStaffActivity(
      staff,
      data.featured ? 'community_fit.feature' : 'community_fit.unfeature',
      'community_fits',
      data.id,
    )
    return { ok: true }
  })

/** Rotates the cover photo 90° clockwise (for sideways phone photos). */
export const rotateCommunityFitPhoto = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()
    const { data: fit, error } = await admin
      .from('community_fits')
      .select('image_url')
      .eq('id', data.id)
      .single()
    if (error) throw error

    const isPrivate = fit.image_url.startsWith(PRIVATE_FIT_IMAGE_PREFIX)
    let input: Buffer
    if (isPrivate) {
      const { data: blob, error: dlError } = await admin.storage
        .from(FIT_UPLOAD_BUCKET)
        .download(fit.image_url.slice(PRIVATE_FIT_IMAGE_PREFIX.length))
      if (dlError) throw dlError
      input = Buffer.from(await blob.arrayBuffer())
    } else {
      const response = await fetch(fit.image_url)
      if (!response.ok) throw new Error('Could not load the photo to rotate.')
      input = Buffer.from(await response.arrayBuffer())
    }
    const rotated = await sharp(input)
      .rotate(90)
      .webp({ quality: 85 })
      .toBuffer()

    let newUrl: string
    if (isPrivate) {
      const path = `processed/${randomUUID()}.webp`
      const { error: upError } = await admin.storage
        .from(FIT_UPLOAD_BUCKET)
        .upload(path, rotated, { contentType: 'image/webp' })
      if (upError) throw upError
      await admin.storage
        .from(FIT_UPLOAD_BUCKET)
        .remove([fit.image_url.slice(PRIVATE_FIT_IMAGE_PREFIX.length)])
      newUrl = `${PRIVATE_FIT_IMAGE_PREFIX}${path}`
    } else {
      const path = `uploads/${randomUUID()}.webp`
      const { error: upError } = await admin.storage
        .from(PUBLIC_BUCKET)
        .upload(path, rotated, { contentType: 'image/webp' })
      if (upError) throw upError
      newUrl = admin.storage.from(PUBLIC_BUCKET).getPublicUrl(path)
        .data.publicUrl
    }

    const { error: updateError } = await admin
      .from('community_fits')
      .update({ image_url: newUrl, updated_at: new Date().toISOString() })
      .eq('id', data.id)
    if (updateError) throw updateError
    await invalidateCommunityFitsCache()
    await logStaffActivity(
      staff,
      'community_fit.rotate',
      'community_fits',
      data.id,
    )
    return { ok: true }
  })
