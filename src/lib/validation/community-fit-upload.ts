import { z } from 'zod'
import { normalizeInstagramHandle } from './admin/community-fits'

/** Shared by the storefront upload form and the server — the server
 *  re-validates everything; the form only uses this for instant feedback. */

export const FIT_UPLOAD_MAX_PHOTOS = 3
export const FIT_UPLOAD_MAX_BYTES = 10 * 1024 * 1024
export const FIT_UPLOAD_ACCEPT =
  'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif'
export const FIT_UPLOAD_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
] as const
export const FIT_UPLOADS_PER_EMAIL_PER_DAY = 3
export const FIT_UPLOADS_PER_IP_PER_DAY = 10
export const FIT_CAPTION_MAX = 150

export const BODY_TYPES = ['slim', 'average', 'athletic', 'broad'] as const
export const BODY_TYPE_LABELS: Record<(typeof BODY_TYPES)[number], string> = {
  slim: 'Slim',
  average: 'Average',
  athletic: 'Athletic',
  broad: 'Broad',
}

export const FIT_FEEDBACK = ['runs_small', 'true_to_size', 'runs_big'] as const
export const FIT_FEEDBACK_LABELS: Record<
  (typeof FIT_FEEDBACK)[number],
  string
> = {
  runs_small: 'Runs small',
  true_to_size: 'True to size',
  runs_big: 'Runs big',
}

export const SIZES_WORN = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'] as const

/** Reasons staff can pick when rejecting an upload (also used in the
 *  optional rejection email). */
export const FIT_REJECT_REASONS = [
  'blurry',
  'not_our_product',
  'inappropriate',
  'duplicate',
  'other',
] as const
export const FIT_REJECT_REASON_LABELS: Record<
  (typeof FIT_REJECT_REASONS)[number],
  string
> = {
  blurry: 'Photo is blurry or too dark',
  not_our_product: "We couldn't see the Spades item in the photo",
  inappropriate: "The photo doesn't meet our guidelines",
  duplicate: 'This photo was already submitted',
  other: "It wasn't a fit for the gallery this time",
}

/** Storage path of a raw upload in the private bucket, as issued by
 *  createFitUploadUrls — anything else is rejected, so a submit can only
 *  ever point at files this flow created. */
export const PENDING_UPLOAD_PATH =
  /^raw\/[0-9a-f-]{36}\.(jpg|jpeg|png|webp|heic|heif)$/

export const createFitUploadUrlsSchema = z.object({
  productId: z.string().uuid(),
  files: z
    .array(
      z.object({
        name: z.string().max(300),
        type: z.enum(FIT_UPLOAD_MIME_TYPES),
        size: z.number().int().positive().max(FIT_UPLOAD_MAX_BYTES, {
          message: 'Each photo must be 10MB or smaller',
        }),
      }),
    )
    .min(1, 'Add at least one photo')
    .max(FIT_UPLOAD_MAX_PHOTOS, `Up to ${FIT_UPLOAD_MAX_PHOTOS} photos`),
})

/** Height comes in as total centimetres (the form converts ft/in). */
export const submitFitUploadSchema = z.object({
  productId: z.string().uuid(),
  paths: z
    .array(z.string().regex(PENDING_UPLOAD_PATH))
    .min(1, 'Add at least one photo')
    .max(FIT_UPLOAD_MAX_PHOTOS),
  sizeWorn: z.enum(SIZES_WORN, { message: 'Pick the size you wore' }),
  fitFeedback: z.enum(FIT_FEEDBACK, { message: 'Tell us how it fits' }),
  heightCm: z
    .number({ message: 'Enter your height' })
    .int()
    .min(100, 'Enter your height')
    .max(250, 'Enter your height'),
  bodyType: z.enum(BODY_TYPES).optional(),
  weightKg: z.number().int().min(30).max(250).optional(),
  name: z.string().trim().max(60).optional(),
  handle: z
    .string()
    .max(100)
    .optional()
    .transform((v) => (v ? normalizeInstagramHandle(v) : undefined))
    .refine(
      (h) => h === undefined || h === '' || /^[a-z0-9._]{1,30}$/.test(h),
      {
        message: 'That Instagram handle doesn’t look right',
      },
    ),
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(254),
  caption: z.string().trim().max(FIT_CAPTION_MAX).optional(),
  consent: z.literal(true, {
    message: 'Please confirm you own this photo and allow us to show it',
  }),
  /** Honeypot — real visitors never see or fill this. */
  website: z.string().max(200).optional(),
})
export type SubmitFitUploadInput = z.input<typeof submitFitUploadSchema>

/** 170 → 5'7" */
export function formatHeight(cm: number): string {
  const totalInches = Math.round(cm / 2.54)
  return `${Math.floor(totalInches / 12)}'${totalInches % 12}"`
}

export function feetInchesToCm(feet: number, inches: number): number {
  return Math.round((feet * 12 + inches) * 2.54)
}
