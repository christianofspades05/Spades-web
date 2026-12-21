/**
 * Batched storefront event ingestion: the browser queues page views,
 * product views and UI events (lib/analytics/event-queue.ts) and posts
 * them here a few at a time, instead of one Vercel Function call per event
 * through recordVisit — tracking was ~92K function calls a day on its own.
 *
 * A plain HTTP endpoint (like api/track/checkout.ts) so the queue can also
 * flush with navigator.sendBeacon when the tab is hidden or closed.
 * Same validation (recordVisitSchema, per event) and the same insert
 * (insertStorefrontVisits) as every other storefront event.
 */
import { createFileRoute } from '@tanstack/react-router'
import { visitorGeoFromHeaders } from '#/lib/utils/visitor-geo'

/** Matches MAX_BATCH_SIZE in lib/analytics/event-queue.ts. */
const MAX_EVENTS_PER_REQUEST = 25

export const Route = createFileRoute('/api/track/events')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { recordVisitSchema } = await import('#/lib/validation/analytics')
        const { insertStorefrontVisits } =
          await import('#/server/analytics/track')

        let parsed: unknown
        try {
          parsed = JSON.parse(await request.text())
        } catch {
          return new Response('Invalid body', { status: 400 })
        }
        const rawEvents =
          parsed && typeof parsed === 'object' && 'events' in parsed
            ? parsed.events
            : null
        if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
          return new Response('Invalid body', { status: 400 })
        }

        // A malformed event is dropped on its own rather than failing the
        // whole batch (one bad event shouldn't lose a visitor's others).
        const events = rawEvents
          .slice(0, MAX_EVENTS_PER_REQUEST)
          .flatMap((raw: unknown) => {
            if (!raw || typeof raw !== 'object') return []
            const { ageMs, ...rest } = raw as { ageMs?: unknown }
            const result = recordVisitSchema.safeParse(rest)
            if (!result.success) return []
            return [
              {
                data: result.data,
                ageMs: typeof ageMs === 'number' ? ageMs : undefined,
              },
            ]
          })
        if (events.length === 0) {
          return new Response('Invalid body', { status: 400 })
        }

        const { country, city } = visitorGeoFromHeaders((name) =>
          request.headers.get(name),
        )
        await insertStorefrontVisits(
          events,
          { country, city },
          request.headers.get('cookie'),
        )
        return Response.json({ ok: true })
      },
    },
  },
})
