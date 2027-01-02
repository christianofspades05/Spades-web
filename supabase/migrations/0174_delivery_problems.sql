-- Something a customer should have received but didn't: a packing photo in
-- TikTok chat, a packing video by email, or any other store email Resend
-- refused. Filled by src/server/orders/delivery-problems.ts; shown on admin
-- Home and emailed to the store owner.
--
-- key identifies one problem ("no_photo:<order id>"), so the check can run
-- every few minutes and still warn about each one once. No customer name or
-- address is stored. Staff read only; writes go through the service-role
-- client.
create table public.delivery_problems (
  key text primary key,
  order_id uuid references public.orders (id) on delete cascade,
  kind text not null,
  message text not null,
  first_seen_at timestamptz not null default now(),
  notified_at timestamptz,
  resolved_at timestamptz
);

create index delivery_problems_open_idx
  on public.delivery_problems (first_seen_at desc)
  where resolved_at is null;
create index delivery_problems_order_id_idx
  on public.delivery_problems (order_id);

alter table public.delivery_problems enable row level security;

create policy "staff read delivery problems"
  on public.delivery_problems
  for select
  using (
    exists (
      select 1 from public.staff_users su
      where su.auth_user_id = (select auth.uid()) and su.is_active
    )
  );
