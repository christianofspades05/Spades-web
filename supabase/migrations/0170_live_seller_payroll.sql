-- TikTok LIVE seller payroll (Analytics → TikTok LIVE → Payroll). Pay is
-- worked out in src/lib/live-pay/compute.ts from tiktok_lives; these tables
-- only hold who the sellers are, who did which session, and what was paid.
--
-- Separate from payroll_employees: LIVE sellers are paid per session, not by
-- clock-in, and most have no admin login.
--
-- Same access rule as the staff payroll tables (0140): RLS on with no
-- policies, so only server functions using the service role can read them.
create table public.live_sellers (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) > 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- The usual seller of a session from a date on. A change adds a row, so past
-- sessions keep the seller they had. seller_id null = nobody from then on.
create table public.live_session_sellers (
  session text not null
    check (session in ('early', 'morning', 'afternoon', 'evening', 'late')),
  effective_from date not null,
  seller_id uuid references public.live_sellers (id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (session, effective_from)
);
create index live_session_sellers_seller_idx
  on public.live_session_sellers (seller_id);

-- Changes to one session on one day: a different seller, and/or corrected
-- hours. slot_key is '2026-12-29:morning', or '2026-12-29:custom-<live id>'.
create table public.live_slot_changes (
  slot_key text primary key,
  slot_date date not null,
  -- false = only the hours were changed; the usual seller still applies.
  seller_set boolean not null default false,
  seller_id uuid references public.live_sellers (id) on delete restrict,
  hours numeric(4, 2) check (hours between 0 and 24),
  updated_by uuid references public.staff_users (id) on delete set null,
  updated_at timestamptz not null default now()
);
create index live_slot_changes_date_idx on public.live_slot_changes (slot_date);
create index live_slot_changes_seller_idx on public.live_slot_changes (seller_id);
create index live_slot_changes_updated_by_idx
  on public.live_slot_changes (updated_by);

-- One row per session paid, saved exactly as it was paid. The primary key is
-- what stops a session from ever being paid twice.
create table public.live_paid_slots (
  slot_key text primary key,
  slot_date date not null,
  seller_id uuid not null references public.live_sellers (id) on delete restrict,
  pay_cents integer not null check (pay_cents >= 0),
  slot jsonb not null,
  paid_at timestamptz not null default now(),
  paid_by uuid references public.staff_users (id) on delete set null
);
create index live_paid_slots_date_idx on public.live_paid_slots (slot_date);
create index live_paid_slots_seller_idx on public.live_paid_slots (seller_id);
create index live_paid_slots_paid_by_idx on public.live_paid_slots (paid_by);

alter table public.live_sellers enable row level security;
alter table public.live_session_sellers enable row level security;
alter table public.live_slot_changes enable row level security;
alter table public.live_paid_slots enable row level security;
