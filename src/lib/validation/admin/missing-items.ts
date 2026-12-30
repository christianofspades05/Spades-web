import { z } from 'zod'

const noteSchema = z
  .string()
  .trim()
  .max(1000)
  .transform((v) => (v === '' ? null : v))
  .nullable()

/** Staff checked a returned parcel: how many units of each line are
 *  missing. 0 clears a line's record. Lines not listed are left as-is. */
export const recordMissingItemsSchema = z.object({
  orderId: z.string().uuid(),
  items: z
    .array(
      z.object({
        orderItemId: z.string().uuid(),
        quantityMissing: z.number().int().min(0).max(999),
        note: noteSchema.optional(),
      }),
    )
    .min(1)
    .max(200),
})

export const setMissingItemReportedSchema = z.object({
  id: z.string().uuid(),
  reported: z.boolean(),
  /** 'different' = a returned_item_checks row (outcome 'wrong'). */
  issue: z.enum(['missing', 'different']).default('missing'),
})

export const updateMissingItemNoteSchema = z.object({
  id: z.string().uuid(),
  note: noteSchema,
})

export const MISSING_ITEMS_REPORTED_FILTERS = [
  'all',
  'reported',
  'not_reported',
] as const
export type MissingItemsReportedFilter =
  (typeof MISSING_ITEMS_REPORTED_FILTERS)[number]

export const RETURN_ISSUE_FILTERS = ['all', 'missing', 'different'] as const
export type ReturnIssueFilter = (typeof RETURN_ISSUE_FILTERS)[number]

export const getMissingItemsAnalyticsSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reported: z.enum(MISSING_ITEMS_REPORTED_FILTERS).default('all'),
  issue: z.enum(RETURN_ISSUE_FILTERS).default('all'),
})

export type RecordMissingItemsInput = z.infer<typeof recordMissingItemsSchema>

/** Staff opened a platform-cancelled parcel whose restock was held (see
 *  migration 0161): how many units of each line actually came back. Every
 *  line of the order must be listed; 0 = none came back. */
export const restockReturnedParcelSchema = z.object({
  orderId: z.string().uuid(),
  items: z
    .array(
      z.object({
        orderItemId: z.string().uuid(),
        returnedQuantity: z.number().int().min(0).max(999),
      }),
    )
    .min(1)
    .max(200),
})
