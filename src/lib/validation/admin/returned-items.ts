import { z } from 'zod'
import {
  RETURNED_ITEM_OUTCOMES,
  RETURNED_PARCEL_KINDS,
  RETURNED_PARCEL_OUTCOMES,
} from '#/lib/admin/returned-items'

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

/** Longest range the past-days "missing" review loads in one go. */
export const RETURNED_ITEMS_MAX_RANGE_DAYS = 62

export const getReturnedItemsSchema = z
  .object({ from: dateKey, to: dateKey })
  .refine((v) => v.from <= v.to, { message: 'from must be on or before to' })
  .refine(
    (v) =>
      (Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`)) /
        86_400_000 <
      RETURNED_ITEMS_MAX_RANGE_DAYS,
    { message: `Pick at most ${RETURNED_ITEMS_MAX_RANGE_DAYS} days` },
  )

/** outcome: undefined leaves it as-is, null un-ticks. note: undefined
 *  leaves it as-is, '' / null clears it. */
export const setReturnedParcelCheckSchema = z
  .object({
    orderId: z.string().uuid(),
    kind: z.enum(RETURNED_PARCEL_KINDS),
    outcome: z.enum(RETURNED_PARCEL_OUTCOMES).nullable().optional(),
    note: z
      .string()
      .trim()
      .max(1000)
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    /** With outcome 'missing_items': units missing per order line, written
     *  to order_missing_items (0 clears a line). */
    missingItems: z
      .array(
        z.object({
          orderItemId: z.string().uuid(),
          quantityMissing: z.number().int().min(0).max(999),
        }),
      )
      .min(1)
      .max(200)
      .optional(),
  })
  .refine((v) => v.outcome !== undefined || v.note !== undefined, {
    message: 'Nothing to save',
  })
  .refine(
    (v) => v.missingItems === undefined || v.outcome === 'missing_items',
    { message: 'Missing units can only be saved with "Missing items"' },
  )
  .refine(
    (v) =>
      v.outcome !== 'missing_items' ||
      (v.missingItems?.some((m) => m.quantityMissing > 0) ?? false),
    { message: 'Enter how many units are missing' },
  )
  .refine((v) => v.outcome !== 'wrong_items' || !!v.note, {
    message: 'Say what came back instead',
  })

/** One product's check (0164). outcome null un-checks it (and takes back
 *  the units it put into stock). */
export const setReturnedItemCheckSchema = z
  .object({
    orderId: z.string().uuid(),
    kind: z.enum(RETURNED_PARCEL_KINDS),
    orderItemId: z.string().uuid(),
    outcome: z.enum(RETURNED_ITEM_OUTCOMES).nullable(),
    /** With 'missing': how many units aren't in the parcel. */
    quantityMissing: z.number().int().min(1).max(999).optional(),
    note: z
      .string()
      .trim()
      .max(1000)
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
  })
  .refine((v) => v.outcome !== 'missing' || v.quantityMissing !== undefined, {
    message: 'Enter how many are missing',
  })
  .refine((v) => v.quantityMissing === undefined || v.outcome === 'missing', {
    message: 'Missing units can only be saved with "Missing"',
  })
  .refine((v) => v.outcome !== 'wrong' || !!v.note, {
    message: 'Say what came back instead',
  })

export const scanReturnedParcelSchema = z.object({
  trackingNumber: z
    .string()
    .trim()
    .min(4, 'Scan or type the tracking number')
    .max(100),
})

export type SetReturnedParcelCheckInput = z.input<
  typeof setReturnedParcelCheckSchema
>

const parcelKindSchema = z.enum(['buyer_return', 'rts'])
const videoMimeSchema = z.enum(['video/webm', 'video/mp4'])

export const createReturnedParcelVideoUploadSchema = z.object({
  orderId: z.string().uuid(),
  kind: parcelKindSchema,
  mimeType: videoMimeSchema,
})

export const saveReturnedParcelVideoSchema = z.object({
  orderId: z.string().uuid(),
  kind: parcelKindSchema,
  path: z.string().min(1).max(300),
  mimeType: videoMimeSchema,
  sizeBytes: z
    .number()
    .int()
    .positive()
    .max(50 * 1024 * 1024),
  durationSeconds: z
    .number()
    .int()
    .min(0)
    .max(60 * 60),
  startedAt: z.string().datetime(),
  trackingNumber: z.string().trim().max(100).nullable(),
})

export const returnedParcelVideoIdSchema = z.object({
  id: z.string().uuid(),
})
