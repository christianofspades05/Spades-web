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
  })
  .refine((v) => v.outcome !== undefined || v.note !== undefined, {
    message: 'Nothing to save',
  })

export type SetReturnedParcelCheckInput = z.input<
  typeof setReturnedParcelCheckSchema
>
