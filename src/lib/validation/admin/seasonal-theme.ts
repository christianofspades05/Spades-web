import { z } from 'zod'
import { STOREFRONT_BRANDS } from '#/lib/validation/admin/storefront-sections'
import { SEASONAL_THEME_MODES } from '#/lib/theme/seasonal'

const isoDateTime = z.string().datetime({ offset: true })

export const setSeasonalThemeSchema = z
  .object({
    brand: z.enum(STOREFRONT_BRANDS),
    mode: z.enum(SEASONAL_THEME_MODES),
    scheduleStart: isoDateTime.nullable(),
    scheduleEnd: isoDateTime.nullable(),
    announcementEnabled: z.boolean(),
    announcementText: z.string().trim().min(1).max(200),
    announcementAfterText: z.string().trim().min(1).max(200),
    deliveryCutoff: isoDateTime.nullable(),
    snowEnabled: z.boolean(),
    giftSectionTitle: z.string().trim().max(60),
    giftCollectionId: z.string().uuid().nullable(),
  })
  .superRefine((value, ctx) => {
    if (value.mode === 'scheduled') {
      if (!value.scheduleStart || !value.scheduleEnd) {
        ctx.addIssue({
          code: 'custom',
          path: ['scheduleStart'],
          message: 'Pick both a start and an end for the schedule.',
        })
        return
      }
    }
    if (
      value.scheduleStart &&
      value.scheduleEnd &&
      Date.parse(value.scheduleEnd) <= Date.parse(value.scheduleStart)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['scheduleEnd'],
        message: 'The schedule must end after it starts.',
      })
    }
  })

export type SetSeasonalThemeInput = z.infer<typeof setSeasonalThemeSchema>
