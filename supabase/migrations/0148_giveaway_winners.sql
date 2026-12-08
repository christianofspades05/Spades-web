-- Giveaway winners. Staff spin a wheel in admin; the wheel is only an
-- animation — the winner itself is picked here, server-side, uniformly at
-- random among confirmed entrants who haven't already won, so the result
-- can't be steered from the browser.
--
-- won_at: null = not a winner; a timestamp records when they were drawn
-- (same nullable-timestamp convention as checked_in_at/confirmed_at).
-- Staff can un-pick a winner (e.g. they didn't do the IG steps) by
-- clearing it, then spin again.
alter table event_registrations add column won_at timestamptz;

create index event_registrations_winners_idx
  on event_registrations (event_id) where won_at is not null;

-- Locks the event row so two staff spinning at the same moment can't push
-- the winner count past winner_count. gen_random_uuid() (pgcrypto-backed,
-- cryptographically random) is used as the sort key rather than random().
create function draw_giveaway_winner(p_event_id uuid)
returns event_registrations
language plpgsql security definer set search_path = public as $$
declare
  ev community_events%rowtype;
  reg event_registrations%rowtype;
  v_winners integer;
begin
  select * into ev from community_events where id = p_event_id for update;
  if ev.id is null then
    raise exception 'Event not found';
  end if;
  if ev.event_type <> 'giveaway' then
    raise exception 'Winners can only be drawn for a giveaway';
  end if;

  select count(*) into v_winners from event_registrations
  where event_id = p_event_id and won_at is not null;
  if v_winners >= ev.winner_count then
    raise exception 'All % winners have already been drawn', ev.winner_count;
  end if;

  select * into reg from event_registrations
  where event_id = p_event_id
    and status = 'confirmed'
    and won_at is null
  order by gen_random_uuid()
  limit 1
  for update;
  if reg.id is null then
    raise exception 'No more eligible entries to draw from';
  end if;

  update event_registrations set won_at = now()
  where id = reg.id
  returning * into reg;
  return reg;
end;
$$;
revoke all on function draw_giveaway_winner(uuid)
  from public, anon, authenticated;
grant execute on function draw_giveaway_winner(uuid) to service_role;
