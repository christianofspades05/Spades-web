-- Giveaway events: a second community-event type alongside the existing
-- "regular" (in-person, slot-capped, optionally paid) kind. A giveaway is
-- always free, has unlimited entries, and never reveals who or how many
-- entered — visitors see the prize worth, the draw date ("spinning the
-- wheel"), the number of winners, the how-to-join steps and a link to the
-- Instagram post; entrants still sign up through the same form, and staff
-- see them in admin as before.
--
-- Column reuse rather than new columns where the meaning lines up:
--   * ends_at  = the draw date/time for a giveaway (entries close at the
--                draw), so every "has it ended yet" query keeps working.
--   * starts_at = when entries open.
--   * total_slots is NULL for a giveaway (= unlimited).
--   * location_name is set to a fixed label server-side (no venue).
alter table community_events
  add column event_type text not null default 'regular'
    check (event_type in ('regular', 'giveaway')),
  add column prize_worth_cents integer check (prize_worth_cents >= 0),
  add column winner_count integer check (winner_count >= 1),
  add column instagram_post_url text,
  add column join_steps text[] not null default '{}';

alter table community_events alter column total_slots drop not null;

alter table community_events add constraint community_events_type_fields
  check (
    case event_type
      when 'regular' then total_slots is not null
      when 'giveaway' then
        total_slots is null
        and fee_cents = 0
        and prize_worth_cents is not null
        and winner_count is not null
    end
  );

-- Same as 0128's reserve_event_slot, except for giveaways:
--   * no capacity check (unlimited entries), and
--   * slots_reserved is NOT incremented. community_events is publicly
--     readable (RLS "public read active events"), so a live counter there
--     would let anyone with the anon key read the giveaway's entry count
--     straight off the REST API. It stays 0; staff count entries from
--     event_registrations instead. (release/remove already clamp the
--     decrement at 0, so they need no change.)
create or replace function reserve_event_slot(
  p_event_id uuid,
  p_full_name text,
  p_age integer,
  p_email text,
  p_phone text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  ev community_events%rowtype;
  reg event_registrations%rowtype;
  existing_id uuid;
  v_waiver text;
  v_fee integer;
begin
  select * into ev from community_events where id = p_event_id for update;
  if ev.id is null then
    raise exception 'Event not found';
  end if;
  if not ev.is_active then
    raise exception 'This event is no longer accepting registrations';
  end if;
  if ev.event_type = 'giveaway' then
    if ev.ends_at <= now() then
      raise exception 'This giveaway is closed';
    end if;
  elsif ev.slots_reserved >= ev.total_slots then
    raise exception 'This event is fully booked';
  end if;

  if p_email is not null then
    select id into existing_id from event_registrations
    where event_id = p_event_id
      and status in ('pending', 'confirmed')
      and lower(email) = lower(p_email)
    limit 1;
    if existing_id is not null then
      raise exception 'This email is already registered for this event';
    end if;

    if exists (
      select 1 from staff_users s
      join auth.users u on u.id = s.auth_user_id
      where s.is_active and lower(u.email) = lower(p_email)
    ) then
      v_waiver := 'staff';
    elsif exists (
      select 1 from creators c
      where c.is_active and lower(c.email) = lower(p_email)
    ) then
      v_waiver := 'affiliate';
    end if;
  end if;

  v_fee := case when v_waiver is not null then 0 else ev.fee_cents end;

  insert into event_registrations (
    event_id, full_name, age, email, phone, fee_cents, status, confirmed_at,
    fee_waiver
  )
  values (
    p_event_id, p_full_name, p_age, p_email, p_phone, v_fee,
    case when v_fee = 0 then 'confirmed' else 'pending' end,
    case when v_fee = 0 then now() else null end,
    -- Only meaningful when it actually waived something (a free event is
    -- just free, whoever registers).
    case when ev.fee_cents > 0 then v_waiver else null end
  )
  returning * into reg;

  if ev.event_type <> 'giveaway' then
    update community_events
    set slots_reserved = slots_reserved + 1, updated_at = now()
    where id = p_event_id;
  end if;

  return to_jsonb(reg);
end;
$$;
revoke all on function reserve_event_slot(uuid, text, integer, text, text)
  from public, anon, authenticated;
grant execute on function reserve_event_slot(uuid, text, integer, text, text)
  to service_role;
