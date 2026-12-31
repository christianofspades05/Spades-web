-- LIVE sellers get their own holidays, so changing one no longer changes the
-- staff payroll (attendance_day_marks), and the other way around. Starts as a
-- copy of the staff list. Replaces the sharing described in 0172.
--
-- Same access rule as the other LIVE payroll tables (0170): RLS on with no
-- policies, so only server functions using the service role can read it.
create table public.live_holidays (
  id uuid primary key default gen_random_uuid(),
  holiday_date date not null unique,
  name text not null check (length(trim(name)) > 0),
  -- true = usual sellers earn at least one session's pay with no LIVE.
  paid_if_off boolean not null default false,
  premium_percent numeric(5, 2) not null default 0
    check (premium_percent between 0 and 500),
  created_at timestamptz not null default now()
);

alter table public.live_holidays enable row level security;

insert into public.live_holidays
  (holiday_date, name, paid_if_off, premium_percent)
select
  mark_date,
  coalesce(nullif(trim(note), ''), 'Holiday'),
  paid_hours > 0,
  premium_percent
from public.attendance_day_marks
where kind = 'holiday' and employee_id is null;
