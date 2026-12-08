export type EventRegistrationStatus = 'pending' | 'confirmed' | 'released'

/** 'regular' = in-person, slot-capped, optionally paid. 'giveaway' = free,
 *  unlimited entries, entry count/names never shown publicly (see
 *  0142_community_event_giveaways.sql). */
export type CommunityEventType = 'regular' | 'giveaway'

export interface CommunityEventRow {
  id: string
  name: string
  slug: string
  location_name: string
  location_map_url: string | null
  image_url: string | null
  latitude: number | null
  longitude: number | null
  starts_at: string
  ends_at: string
  /** Null for a giveaway (unlimited entries). */
  total_slots: number | null
  /** Always 0 for a giveaway — the entry count is never stored on this
   *  publicly readable row. */
  slots_reserved: number
  fee_cents: number
  is_active: boolean
  event_type: CommunityEventType
  /** Giveaway only: total worth of the prizes, in centavos. For a
   *  giveaway, starts_at = entries open and ends_at = the draw. */
  prize_worth_cents: number | null
  /** Giveaway only. */
  winner_count: number | null
  /** Giveaway only. */
  instagram_post_url: string | null
  /** Giveaway only: "how to join" steps, in order. */
  join_steps: string[]
  created_at: string
  updated_at: string
}

export interface EventRegistrationRow {
  id: string
  event_id: string
  full_name: string
  age: number
  email: string | null
  phone: string | null
  fee_cents: number
  status: EventRegistrationStatus
  xendit_invoice_id: string | null
  confirmed_at: string | null
  released_at: string | null
  checked_in_at: string | null
  cancel_token: string | null
  reminder_sent_at: string | null
  /** Giveaway only: when this entrant was drawn as a winner; null = not a
   *  winner (see draw_giveaway_winner, 0148_giveaway_winners.sql). */
  won_at: string | null
  created_at: string
  /** Why an otherwise-paid event was free for this registrant — set by
   *  reserve_event_slot when the email matches an active affiliate
   *  (creators) or website admin (staff_users). Null otherwise. */
  fee_waiver: 'affiliate' | 'staff' | null
}

type Table<T> = {
  Row: { [K in keyof T]: T[K] }
  Insert: { [K in keyof T]?: T[K] }
  Update: { [K in keyof T]?: T[K] }
  Relationships: []
}

export type CommunityEventsTables = {
  community_events: Table<CommunityEventRow>
  event_registrations: Table<EventRegistrationRow>
}
