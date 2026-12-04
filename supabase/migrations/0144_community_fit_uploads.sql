-- Customer photo uploads ("How Others Are Wearing It" on product pages).
--
-- Extends community_fits rather than adding a second table, so admin
-- Instagram fits and customer uploads are one gallery: every approved,
-- active fit linked to a product (community_fit_products) shows on that
-- product's page. A customer upload starts as status 'pending' and is never
-- publicly readable until staff approve it.

-- Customer uploads have no Instagram post, and the handle is optional for
-- them (the existing `handle` column doubles as the uploader's optional
-- @handle, so there's one place a handle lives).
alter table community_fits alter column instagram_url drop not null;
alter table community_fits alter column handle drop not null;

alter table community_fits
  add column source text not null default 'admin'
    check (source in ('admin', 'customer_upload', 'review', 'instagram')),
  add column status text not null default 'approved'
    check (status in ('pending', 'approved', 'rejected')),
  -- Photos 2 and 3 of an upload (image_url stays the cover photo).
  add column extra_image_urls text[] not null default '{}',
  add column customer_id uuid references customers (id) on delete set null,
  add column uploader_name text,
  -- Never shown publicly or returned by any storefront read (see the
  -- storefront query's explicit column list) — used for the
  -- verified-buyer check and the approval/rejection emails only.
  add column uploader_email text,
  -- sha256 of the uploader's IP, for the per-IP daily upload limit only.
  add column uploader_ip_hash text,
  add column order_id uuid references orders (id) on delete set null,
  add column verified_buyer boolean not null default false,
  add column height_cm integer check (height_cm between 100 and 250),
  add column weight_kg integer check (weight_kg between 30 and 250),
  add column body_type text
    check (body_type in ('slim', 'average', 'athletic', 'broad')),
  add column size_worn text,
  add column fit_feedback text
    check (fit_feedback in ('runs_small', 'true_to_size', 'runs_big')),
  add column caption text check (char_length(caption) <= 150),
  add column consent_at timestamptz,
  add column rejected_reason text,
  add column approved_by uuid references staff_users (id) on delete set null,
  add column approved_at timestamptz,
  add column featured boolean not null default false,
  -- Set the moment the approval reward (email + voucher) is claimed, so a
  -- double-click or a re-approve can never send it twice.
  add column reward_sent_at timestamptz,
  add column reward_discount_id uuid references discounts (id) on delete set null;

-- Every customer upload must carry consent.
alter table community_fits
  add constraint community_fits_upload_consent
  check (source <> 'customer_upload' or consent_at is not null);

-- Rate-limit lookups (uploads per email / per IP in the last 24h) and the
-- admin Pending tab.
create index community_fits_status_created_idx
  on community_fits (status, created_at desc);
create index community_fits_uploader_email_idx
  on community_fits (lower(uploader_email), created_at desc)
  where uploader_email is not null;
create index community_fits_uploader_ip_idx
  on community_fits (uploader_ip_hash, created_at desc)
  where uploader_ip_hash is not null;
create index community_fits_customer_id_idx on community_fits (customer_id);
create index community_fits_order_id_idx on community_fits (order_id);
create index community_fits_approved_by_idx on community_fits (approved_by);
create index community_fits_reward_discount_id_idx
  on community_fits (reward_discount_id);

-- Public reads: approved AND active only (was: active only). Existing rows
-- default to 'approved', so nothing currently shown disappears.
drop policy "public read active community fits" on community_fits;
create policy "public read approved community fits"
  on community_fits for select
  using (is_active = true and status = 'approved');

drop policy "public read active community fit products"
  on community_fit_products;
create policy "public read approved community fit products"
  on community_fit_products for select using (
    exists (
      select 1 from community_fits f
      where f.id = community_fit_products.fit_id
        and f.is_active
        and f.status = 'approved'
    )
  );

-- Approval reward settings (single row). Staff change these on the admin
-- Community Fits page; `enabled = false` turns the voucher off entirely.
create table community_fit_reward_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  amount_cents integer not null default 5000 check (amount_cents > 0),
  min_spend_cents integer not null default 100000 check (min_spend_cents >= 0),
  valid_days integer not null default 30 check (valid_days between 1 and 365),
  updated_at timestamptz not null default now()
);
insert into community_fit_reward_settings (id) values (true);
-- Read and written only through admin server functions (service role).
alter table community_fit_reward_settings enable row level security;

-- Customer uploads land here first: a PRIVATE bucket, so a pending photo is
-- never publicly reachable. Uploads go through short-lived signed upload
-- URLs issued by a server function; on approval the processed photo is
-- copied into the public community-fits bucket. Size/type limits are
-- enforced by Storage itself, not just the browser.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'community-fit-uploads',
  'community-fit-uploads',
  false,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
)
on conflict (id) do nothing;
