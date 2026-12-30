import { z } from 'zod'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { DATE_RANGE_PRESETS } from '#/lib/utils/date-range'
import { MISSING_ITEMS_REPORTED_FILTERS } from '#/lib/validation/admin/missing-items'

/**
 * Missing Items moved into Returns Management (the "Missing & Different"
 * tab); old links and bookmarks land there with the same filters.
 */
export const Route = createFileRoute('/admin/missing-items/')({
  validateSearch: z.object({
    range: z.enum(DATE_RANGE_PRESETS).catch('last_30_days'),
    from: z.string().optional(),
    to: z.string().optional(),
    reported: z.enum(MISSING_ITEMS_REPORTED_FILTERS).catch('all'),
  }),
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/admin/returns',
      search: {
        tab: 'missing',
        range: search.range,
        from: search.from,
        to: search.to,
        reported: search.reported,
        issue: 'all',
      },
      replace: true,
    })
  },
})
