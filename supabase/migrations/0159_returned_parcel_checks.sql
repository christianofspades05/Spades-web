-- Returned Items checklist (admin > Analytics > Cancelled & Returns >
-- Returned Items): staff tick each parcel that a marketplace or our own
-- courier flow says came back to us, as they physically unpack it, so
-- parcels marked "returned" that never actually arrive can be followed up
-- with the courier/platform.
--
-- The list itself is NOT stored here. It is computed from existing data:
--   kind = 'buyer_return': returns rows (TikTok Shop / Shopee) that the
--     platform completed (status refunded/received), dated by resolved_at.
--   kind = 'rts': cancelled orders that were a failed delivery (storefront
--     cancellation_reason = 'failed_delivery', or TikTok's
--     'Package delivery failed'), dated by cancelled_at.
-- A row here exists only once staff touch a parcel: outcome 'received'
-- (it physically arrived), 'no_parcel' (refund-only, nothing was ever
-- shipped back), or null with just a note. No row / null outcome = still
-- missing.
--
-- One row per order and kind, because a marketplace return can span
-- several returns rows (one per SKU) that all arrive in a single parcel.
--
-- Staff-only. RLS on with a read policy for active staff; writes go
-- through server functions using the service-role client.
create table public.returned_parcel_checks (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  kind text not null check (kind in ('buyer_return', 'rts')),
  outcome text check (outcome is null or outcome in ('received', 'no_parcel')),
  note text check (note is null or char_length(note) <= 1000),
  checked_at timestamptz,
  checked_by uuid references public.staff_users (id) on delete set null,
  updated_by uuid references public.staff_users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, kind)
);

create index returned_parcel_checks_checked_by_idx
  on public.returned_parcel_checks (checked_by);
create index returned_parcel_checks_updated_by_idx
  on public.returned_parcel_checks (updated_by);

alter table public.returned_parcel_checks enable row level security;

create policy "staff read returned parcel checks"
  on public.returned_parcel_checks
  for select
  using (
    exists (
      select 1 from public.staff_users su
      where su.auth_user_id = (select auth.uid()) and su.is_active
    )
  );

-- The checklist dates marketplace returns by resolved_at (RTS uses
-- orders.cancelled_at, already indexed in 0021).
create index if not exists returns_resolved_at_idx
  on public.returns (resolved_at)
  where resolved_at is not null;
