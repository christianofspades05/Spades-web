import { z } from 'zod'
import {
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

export type SetReturnedParcelCheckInput = z.input<
  typeof setReturnedParcelCheckSchema
>
