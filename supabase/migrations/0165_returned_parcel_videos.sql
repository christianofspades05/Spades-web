-- Returns Management > Returned Items: unboxing videos.
--
-- TikTok Shop (and Shopee) want an unboxing video before they rule on a
-- return claim. When staff scan a returned parcel's tracking number on the
-- packing PC, its webcam starts recording (order number, tracking number
-- and the time are drawn on the video), and recording stops once every
-- item in that parcel is checked, or on Stop (5 minutes at most).
--
-- The video goes straight from the browser to a PRIVATE Storage bucket via
-- a short-lived signed upload URL (never through a server function: Vercel's
-- ~4.5 MB request body cap), and staff watch it through short-lived signed
-- URLs. Videos are deleted after 30 days by the daily cron
-- (deleted_at set, storage object removed); the row stays as a record that
-- a video existed.

create table if not exists returned_parcel_videos (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  -- Same parcel kinds as returned_item_checks (buyer_return / rts).
  kind text not null check (kind in ('buyer_return', 'rts')),
  tracking_number text,
  storage_path text not null unique,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  duration_seconds integer not null check (duration_seconds >= 0),
  started_at timestamptz not null,
  recorded_by uuid references public.staff_users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- Set when the 30-day cleanup removed the file.
  deleted_at timestamptz
);

create index if not exists returned_parcel_videos_order_idx
  on returned_parcel_videos (order_id);
-- The cleanup looks for live videos older than 30 days.
create index if not exists returned_parcel_videos_live_created_idx
  on returned_parcel_videos (created_at)
  where deleted_at is null;
create index if not exists returned_parcel_videos_recorded_by_idx
  on returned_parcel_videos (recorded_by);

-- Written only by admin server functions (service role); active staff can
-- read, like returned_item_checks.
alter table returned_parcel_videos enable row level security;

drop policy if exists "Active staff can read returned parcel videos"
  on returned_parcel_videos;
create policy "Active staff can read returned parcel videos"
  on returned_parcel_videos for select
  to authenticated
  using (
    exists (
      select 1 from public.staff_users su
      where su.auth_user_id = (select auth.uid()) and su.is_active
    )
  );

-- Private bucket; Storage enforces the size and type limits itself.
-- 50 MB is ~5 minutes at the recorder's ~1 Mbps.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'returned-parcel-videos',
  'returned-parcel-videos',
  false,
  52428800,
  array['video/webm', 'video/mp4']
)
on conflict (id) do nothing;
