/**
 * Shipmate -> store: "this order is packed, here is its photo". The store
 * holds the TikTok Shop login, so it does the sending. Authenticated with a
 * shared secret (SHIPMATE_API_SECRET, set in both apps).
 *
 * Multipart fields: orderId (uuid), photo (JPEG/PNG), manual ("true" when
 * staff pressed Send). Vercel caps request bodies at 4.5 MB.
 *
 * Server-only modules are imported dynamically for the same reason as
 * src/routes/api/cron/review-requests.ts.
 */
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

const MAX_PHOTO_BYTES = 4 * 1024 * 1024
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png'])

async function isAuthorized(request: Request): Promise<boolean> {
  const expected = process.env.SHIPMATE_API_SECRET
  if (!expected) {
    console.error('SHIPMATE_API_SECRET is not set — rejecting the request.')
    return false
  }
  const { createHash, timingSafeEqual } = await import('node:crypto')
  const digest = (s: string) => createHash('sha256').update(s).digest()
  return timingSafeEqual(
    digest(request.headers.get('authorization') ?? ''),
    digest(`Bearer ${expected}`),
  )
}

export const Route = createFileRoute('/api/shipmate/packing-photo')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isAuthorized(request))) {
          return Response.json({ error: 'Unauthorized' }, { status: 401 })
        }
        const form = await request.formData().catch(() => null)
        const orderId = z.string().uuid().safeParse(form?.get('orderId'))
        const photo = form?.get('photo')
        if (!orderId.success || !(photo instanceof Blob)) {
          return Response.json(
            { error: 'orderId and photo are required' },
            { status: 400 },
          )
        }
        if (
          !PHOTO_TYPES.has(photo.type) ||
          photo.size === 0 ||
          photo.size > MAX_PHOTO_BYTES
        ) {
          return Response.json(
            { error: 'The photo must be a JPEG or PNG up to 4 MB' },
            { status: 400 },
          )
        }

        const { sendPackingPhoto } =
          await import('#/server/integrations/marketplaces/packing-photo')
        try {
          const result = await sendPackingPhoto({
            orderId: orderId.data,
            photo: Buffer.from(await photo.arrayBuffer()),
            contentType: photo.type,
            manual: form?.get('manual') === 'true',
          })
          return Response.json(result)
        } catch (err) {
          console.error('[packing-photo] send failed', err)
          return Response.json(
            { error: 'Could not send the photo' },
            { status: 500 },
          )
        }
      },
    },
  },
})
