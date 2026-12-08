import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { getSupabaseServerClient } from '#/lib/supabase/server'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import type { CommunityEventRow } from '#/types/community-events'
import {
  storeLocalDateKey,
  storeLocalDateTimeToUtcIso,
} from '#/lib/utils/date-range'

/** After its draw, a giveaway stays listed (homepage + /events) for the
 *  rest of the draw day plus this many days, Manila time, so visitors can
 *  still find it and see the winners. */
const GIVEAWAY_RESULTS_DAYS = 4

/** Giveaways drawn at or after this instant are still listed. */
function giveawayListedSince(now: Date): string {
  const todayStart = new Date(
    storeLocalDateTimeToUtcIso(`${storeLocalDateKey(now.toISOString())}T00:00`),
  )
  todayStart.setUTCDate(todayStart.getUTCDate() - GIVEAWAY_RESULTS_DAYS)
  return todayStart.toISOString()
}

/** Upcoming, active community events — public, no staff auth, RLS-scoped
 *  (see "public read active events" policy, 0106_community_events.sql) so
 *  this stays safe even if called from anywhere other than the Spades
 *  storefront by mistake. Past events (starts_at already elapsed) are
 *  deliberately excluded — this is a "what's coming up" listing, not an
 *  events archive. */
export const listUpcomingEvents = createServerFn({ method: 'GET' }).handler(
  async (): Promise<CommunityEventRow[]> => {
    const supabase = getSupabaseServerClient()
    const now = new Date().toISOString()
    const since = giveawayListedSince(new Date())
    const { data, error } = await supabase
      .from('community_events')
      .select('*')
      // A giveaway stays listed while entries are open (until the draw,
      // stored in ends_at) and for a few days after, to show the winners.
      .or(
        `starts_at.gte."${now}",and(event_type.eq.giveaway,ends_at.gte."${since}")`,
      )
      .order('starts_at', { ascending: true })
    if (error) throw error
    return data
  },
)

export type HomepageEvent = Pick<
  CommunityEventRow,
  | 'id'
  | 'slug'
  | 'name'
  | 'image_url'
  | 'location_name'
  | 'starts_at'
  | 'ends_at'
  | 'fee_cents'
  | 'total_slots'
  | 'slots_reserved'
  | 'event_type'
  | 'prize_worth_cents'
  | 'winner_count'
>

/** Events still worth promoting on the homepage: anything that hasn't
 *  ended yet, so an event that's already started still shows while it's
 *  happening (unlike listUpcomingEvents, which drops it at start time).
 *  Public, RLS-scoped the same way as listUpcomingEvents. */
export const listOngoingEvents = createServerFn({ method: 'GET' }).handler(
  async (): Promise<HomepageEvent[]> => {
    const supabase = getSupabaseServerClient()
    const { data, error } = await supabase
      .from('community_events')
      .select(
        'id, slug, name, image_url, location_name, starts_at, ends_at, fee_cents, total_slots, slots_reserved, event_type, prize_worth_cents, winner_count',
      )
      .or(
        `ends_at.gte."${new Date().toISOString()}",and(event_type.eq.giveaway,ends_at.gte."${giveawayListedSince(new Date())}")`,
      )
      .order('starts_at', { ascending: true })
      .limit(20)
    if (error) throw error
    // Fully booked events are left off the homepage (they stay on /events).
    // PostgREST can't compare two columns, so this filters in memory. A
    // giveaway (total_slots null) is unlimited, so it's never fully booked.
    return data
      .filter(
        (event) =>
          event.total_slots === null ||
          event.slots_reserved < event.total_slots,
      )
      .slice(0, 4)
  },
)

export const getEventBySlug = createServerFn({ method: 'GET' })
  .validator(z.object({ slug: z.string() }))
  .handler(async ({ data }): Promise<CommunityEventRow | null> => {
    const supabase = getSupabaseServerClient()
    const { data: event, error } = await supabase
      .from('community_events')
      .select('*')
      .eq('slug', data.slug)
      .maybeSingle()
    if (error) throw error
    return event
  })

/**
 * Public roster for the "Meet community participants" sidebar on an
 * event's own page — names only, confirmed registrants only (no pending/
 * released), never email/phone/age. event_registrations itself has no
 * public read RLS policy at all (see 0106_community_events.sql's own
 * comment on that) and deliberately stays that way; this goes through the
 * admin client instead and selects only full_name, so the response a
 * visitor's browser actually receives can't leak anything beyond what the
 * page is meant to show, regardless of what a future column addition to
 * event_registrations might otherwise expose.
 */
export const listEventParticipantNames = createServerFn({ method: 'GET' })
  .validator(z.object({ eventId: z.string().uuid() }))
  .handler(async ({ data }): Promise<string[]> => {
    const admin = getSupabaseAdminClient()
    // Giveaway entrants are never shown publicly — enforced here, not just
    // by the page skipping the call.
    const { data: event, error: eventError } = await admin
      .from('community_events')
      .select('event_type')
      .eq('id', data.eventId)
      .maybeSingle()
    if (eventError) throw eventError
    if (!event || event.event_type === 'giveaway') return []
    const { data: rows, error } = await admin
      .from('event_registrations')
      .select('full_name')
      .eq('event_id', data.eventId)
      .eq('status', 'confirmed')
      .order('full_name', { ascending: true })
    if (error) throw error
    return rows.map((r) => r.full_name)
  })

export interface NearbyEventCandidate {
  slug: string
  name: string
  latitude: number
  longitude: number
}

/** Upcoming + active events that have coordinates set — the small, cheap
 *  payload NearbyEventPopup.tsx fetches once per page load to check
 *  client-side (via the visitor's own browser-geolocated position,
 *  something only the client can know) whether any are nearby. Events
 *  with no latitude/longitude set never appear here, same as they never
 *  show in admin/community's "near you" reasoning. */
export const getNearbyEventCandidates = createServerFn({
  method: 'GET',
}).handler(async (): Promise<NearbyEventCandidate[]> => {
  const supabase = getSupabaseServerClient()
  const { data, error } = await supabase
    .from('community_events')
    .select('slug, name, latitude, longitude')
    .gte('starts_at', new Date().toISOString())
    .not('latitude', 'is', null)
    .not('longitude', 'is', null)
  if (error) throw error
  return data
})

/** Public winners list for a giveaway's page, in draw order, full names
 *  as entered (the owner wants winners named in full). Goes through the admin client because
 *  event_registrations has no public read policy (see
 *  listEventParticipantNames); returns [] for anything but a giveaway. */
export const listPublicGiveawayWinners = createServerFn({ method: 'GET' })
  .validator(z.object({ eventId: z.string().uuid() }))
  .handler(async ({ data }): Promise<string[]> => {
    const admin = getSupabaseAdminClient()
    const { data: event, error: eventError } = await admin
      .from('community_events')
      .select('event_type, is_active')
      .eq('id', data.eventId)
      .maybeSingle()
    if (eventError) throw eventError
    if (!event || !event.is_active || event.event_type !== 'giveaway') return []
    const { data: rows, error } = await admin
      .from('event_registrations')
      .select('full_name')
      .eq('event_id', data.eventId)
      .not('won_at', 'is', null)
      .order('won_at', { ascending: true })
    if (error) throw error
    return rows.map((r) => r.full_name.trim())
  })
