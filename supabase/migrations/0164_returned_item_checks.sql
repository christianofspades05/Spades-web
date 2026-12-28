-- Returns Management > Returned Items, per product instead of per parcel.
--
-- 1. returned_item_checks: staff check each line of a returned parcel as
--    they unpack it: received (all units back), missing (some/all units not
--    in the parcel; the shortfall goes on Missing Items, order_missing_items)
--    or wrong (a different item came back; note says what). Units received
--    go back into stock right away through set_returned_item_check below.
--    The parcel-level row (returned_parcel_checks) keeps the note and the
--    "no parcel (refund only)" outcome, and its outcome is kept in step
--    with the item checks by the server.
--
-- 2. returned_parcel_scans: staff scan a website (storefront / admin)
--    order's tracking number when its parcel comes back. That adds the
--    order to that day's checklist WITHOUT cancelling it; staff still
--    cancel it on the Orders page as before.
--
-- Staff-only, like 0159: RLS on with a read policy for active staff;
-- writes go through server functions using the service-role client.

create table public.returned_item_checks (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  kind text not null check (kind in ('buyer_return', 'rts')),
  order_item_id uuid not null references public.order_items (id) on delete cascade,
  outcome text not null check (outcome in ('received', 'missing', 'wrong')),
  quantity_received integer not null check (quantity_received >= 0),
  -- Units this check put back into stock (0 when an earlier restock, e.g.
  -- cancelling with "Restock inventory", already covered them).
  restocked_quantity integer not null default 0 check (restocked_quantity >= 0),
  note text check (note is null or char_length(note) <= 1000),
  checked_by uuid references public.staff_users (id) on delete set null,
  checked_at timestamptz not null default now(),
  unique (order_id, kind, order_item_id)
);

create index returned_item_checks_order_item_id_idx
  on public.returned_item_checks (order_item_id);
create index returned_item_checks_checked_by_idx
  on public.returned_item_checks (checked_by);

alter table public.returned_item_checks enable row level security;

create policy "staff read returned item checks"
  on public.returned_item_checks
  for select
  using (
    exists (
      select 1 from public.staff_users su
      where su.auth_user_id = (select auth.uid()) and su.is_active
    )
  );

create table public.returned_parcel_scans (
  order_id uuid primary key references public.orders (id) on delete cascade,
  tracking_number text not null check (char_length(tracking_number) <= 100),
  scanned_by uuid references public.staff_users (id) on delete set null,
  scanned_at timestamptz not null default now()
);

create index returned_parcel_scans_scanned_at_idx
  on public.returned_parcel_scans (scanned_at);
create index returned_parcel_scans_scanned_by_idx
  on public.returned_parcel_scans (scanned_by);

alter table public.returned_parcel_scans enable row level security;

create policy "staff read returned parcel scans"
  on public.returned_parcel_scans
  for select
  using (
    exists (
      select 1 from public.staff_users su
      where su.auth_user_id = (select auth.uid()) and su.is_active
    )
  );

-- Records (or clears, p_outcome null) one line's check and moves stock to
-- match, atomically and once: the order row is locked so two staff ticking
-- the same parcel can't both restock.
--
-- Units already put back by something else are never added twice:
--  rts (failed delivery): the order's earlier restocks of that variant
--    (cancelling with "Restock inventory" = 'order_cancel', or confirming a
--    held marketplace parcel = 'parcel_returned') count first.
--  buyer_return: returns rows for that line already restocked when they
--    were recorded (admin-recorded returns, returns.restocked_at).
-- Unticking takes back exactly what the check added; it fails if those
-- units have been sold again since (on hand would go below zero).
--
-- Returns the stock change applied (negative when units were taken back).
create or replace function public.set_returned_item_check(
  p_order_id uuid,
  p_kind text,
  p_order_item_id uuid,
  p_outcome text,
  p_quantity_received integer,
  p_note text,
  p_staff_id uuid
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line order_items%rowtype;
  v_existing returned_item_checks%rowtype;
  v_received integer;
  v_external integer := 0;
  v_group_received integer := 0;
  v_group_restocked integer := 0;
  v_target integer := 0;
  v_delta integer := 0;
begin
  if p_kind not in ('buyer_return', 'rts') then
    raise exception 'Unknown parcel kind';
  end if;
  if p_outcome is not null and p_outcome not in ('received', 'missing', 'wrong') then
    raise exception 'Unknown outcome';
  end if;

  perform 1 from orders where id = p_order_id for update;
  if not found then
    raise exception 'Order not found';
  end if;

  select * into v_line from order_items
  where id = p_order_item_id and order_id = p_order_id;
  if not found then
    raise exception 'That item is not on this order';
  end if;

  v_received := case when p_outcome is null then 0 else coalesce(p_quantity_received, 0) end;
  if v_received < 0 or v_received > v_line.quantity then
    raise exception 'Only % of % were ordered', v_line.quantity, v_line.product_name_snapshot;
  end if;

  select * into v_existing from returned_item_checks
  where order_id = p_order_id and kind = p_kind and order_item_id = p_order_item_id;

  if v_line.variant_id is not null then
    if p_kind = 'rts' then
      -- Same variant can sit on more than one line: share the earlier
      -- restocks across all of them.
      select coalesce(sum(m.quantity_delta), 0) into v_external
      from inventory_movements m
      where m.reference_type in ('order_cancel', 'parcel_returned')
        and m.reference_id = p_order_id
        and m.variant_id = v_line.variant_id
        and m.movement_type = 'return_in';

      select coalesce(sum(c.quantity_received), 0), coalesce(sum(c.restocked_quantity), 0)
        into v_group_received, v_group_restocked
      from returned_item_checks c
      join order_items oi on oi.id = c.order_item_id
      where c.order_id = p_order_id
        and c.kind = 'rts'
        and c.order_item_id <> p_order_item_id
        and oi.variant_id = v_line.variant_id;
    else
      select coalesce(sum(r.quantity), 0) into v_external
      from returns r
      where r.order_item_id = p_order_item_id
        and r.restocked_at is not null
        and r.status <> 'rejected';
    end if;

    v_target := greatest(0, v_group_received + v_received - v_external) - v_group_restocked;
    v_target := least(v_received, greatest(0, v_target));
    v_delta := v_target - coalesce(v_existing.restocked_quantity, 0);

    if v_delta > 0 then
      perform restock_variant_stock(v_line.variant_id, v_delta, 'main', 'returned_item_check', p_order_id);
    elsif v_delta < 0 then
      begin
        update inventory
        set quantity_on_hand = quantity_on_hand + v_delta,
            updated_at = now()
        where variant_id = v_line.variant_id and location_code = 'main';
      exception when check_violation then
        raise exception 'Those units were already sold again, so they can''t be taken back out of stock. Fix the count on the Inventory page.';
      end;
      insert into inventory_movements (variant_id, location_code, movement_type, quantity_delta, reference_type, reference_id)
      values (v_line.variant_id, 'main', 'adjustment', v_delta, 'returned_item_uncheck', p_order_id);
    end if;
  end if;

  if p_outcome is null then
    delete from returned_item_checks where id = v_existing.id;
  elsif v_existing.id is null then
    insert into returned_item_checks
      (order_id, kind, order_item_id, outcome, quantity_received, restocked_quantity, note, checked_by)
    values
      (p_order_id, p_kind, p_order_item_id, p_outcome, v_received, v_target, p_note, p_staff_id);
  else
    update returned_item_checks
    set outcome = p_outcome,
        quantity_received = v_received,
        restocked_quantity = v_target,
        note = p_note,
        checked_by = case when outcome = p_outcome then checked_by else p_staff_id end,
        checked_at = case when outcome = p_outcome then checked_at else now() end
    where id = v_existing.id;
  end if;

  -- A held marketplace failed delivery (0161): once every line is checked
  -- here, the hold is done — stock was handled line by line above.
  if p_kind = 'rts' then
    update orders o
    set restock_pending_since = null
    where o.id = p_order_id
      and o.restock_pending_since is not null
      and not exists (
        select 1 from order_items oi
        where oi.order_id = p_order_id
          and not exists (
            select 1 from returned_item_checks c
            where c.order_id = p_order_id and c.kind = 'rts' and c.order_item_id = oi.id
          )
      );
  end if;

  return v_delta;
end;
$$;

revoke execute on function public.set_returned_item_check(uuid, text, uuid, text, integer, text, uuid)
  from public, anon, authenticated;
