-- Missing items on returned parcels: when staff check a failed-delivery
-- parcel the courier/3PL brought back and some units aren't in it, each
-- affected order line gets one row here. Feeds the admin Missing Items
-- page (units/value lost, by channel and courier) and the order detail
-- label ("Missing: 1 · Reported") so staff know whether it has already
-- been raised with the courier.
--
-- Recording a missing unit never touches inventory: a missing unit is not
-- restocked (the cancel/restock paths subtract it), and nothing here
-- deducts stock either.
--
-- Staff-only. RLS on with a read policy for active staff; writes go
-- through server functions using the service-role client.
create table public.order_missing_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  order_item_id uuid not null unique
    references public.order_items (id) on delete cascade,
  variant_id uuid references public.product_variants (id) on delete set null,
  quantity_missing integer not null check (quantity_missing > 0),
  note text check (note is null or char_length(note) <= 1000),
  reported boolean not null default false,
  reported_at timestamptz,
  reported_by uuid references public.staff_users (id) on delete set null,
  created_by uuid references public.staff_users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index order_missing_items_order_id_idx
  on public.order_missing_items (order_id);
create index order_missing_items_created_at_idx
  on public.order_missing_items (created_at);
create index order_missing_items_variant_id_idx
  on public.order_missing_items (variant_id);
create index order_missing_items_reported_by_idx
  on public.order_missing_items (reported_by);
create index order_missing_items_created_by_idx
  on public.order_missing_items (created_by);

alter table public.order_missing_items enable row level security;

create policy "staff read missing items" on public.order_missing_items
  for select
  using (
    exists (
      select 1 from public.staff_users su
      where su.auth_user_id = (select auth.uid()) and su.is_active
    )
  );

-- Backfill from failed-delivery checks already done (0154's
-- returned_quantity), dated when the order was cancelled.
insert into public.order_missing_items
  (order_id, order_item_id, variant_id, quantity_missing, created_at, updated_at)
select oi.order_id, oi.id, oi.variant_id,
       oi.quantity - oi.returned_quantity,
       coalesce(o.cancelled_at, oi.created_at),
       coalesce(o.cancelled_at, oi.created_at)
from public.order_items oi
join public.orders o on o.id = oi.order_id
where oi.returned_quantity is not null
  and oi.returned_quantity < oi.quantity
on conflict (order_item_id) do nothing;
