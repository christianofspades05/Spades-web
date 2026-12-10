-- Seasonal storefront theme (Christmas) — one settings row per brand.
--
-- The storefront reads this through the root loader (shared cache, 300s,
-- invalidated on every admin save) and passes it to an inline <head>
-- script that decides, in the visitor's browser, whether the season is
-- live right now. So the schedule starts/ends on time even when a page is
-- served from the CDN cache, and no redeploy is ever needed.
--
-- mode:
--   'default'   — never show the Christmas theme
--   'christmas' — always show it (until switched back)
--   'scheduled' — show it only between schedule_start and schedule_end
--
-- Only Spades gets a row for now; the other brands simply have none and
-- always render the default theme.

create table public.storefront_seasonal_theme (
  brand text primary key,
  mode text not null default 'scheduled'
    check (mode in ('default', 'christmas', 'scheduled')),
  schedule_start timestamptz,
  schedule_end timestamptz,
  announcement_enabled boolean not null default true,
  -- {date} is replaced by the delivery cutoff, e.g. "Dec 18" (shown bold).
  announcement_text text not null default
    '🎄 Christmas drop is live · Order by {date} for delivery before Christmas',
  announcement_after_text text not null default
    'Orders after {date} may arrive after Christmas.',
  delivery_cutoff timestamptz,
  snow_enabled boolean not null default false,
  gift_section_title text not null default 'Christmas picks',
  gift_collection_id uuid references public.collections (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint storefront_seasonal_theme_schedule_order
    check (schedule_start is null or schedule_end is null or schedule_end > schedule_start),
  constraint storefront_seasonal_theme_text_lengths
    check (
      char_length(announcement_text) <= 200
      and char_length(announcement_after_text) <= 200
      and char_length(gift_section_title) <= 60
    )
);

create index storefront_seasonal_theme_gift_collection_id_idx
  on public.storefront_seasonal_theme (gift_collection_id);

alter table public.storefront_seasonal_theme enable row level security;

-- Same as storefront_maintenance_mode / storefront_banner: nothing
-- sensitive here, every visitor's page needs it. Writes go through the
-- service-role client in server/admin/seasonal-theme.ts only.
create policy "Seasonal theme is publicly readable"
  on public.storefront_seasonal_theme
  for select
  using (true);

-- Default schedule: Dec 13, 2026 00:00 → Dec 26, 2026 23:59 Manila time;
-- delivery cutoff Dec 18, 2026 end of day Manila time.
insert into public.storefront_seasonal_theme
  (brand, mode, schedule_start, schedule_end, delivery_cutoff)
values (
  'spades',
  'scheduled',
  '2026-12-13 00:00:00+08',
  '2026-12-26 23:59:59+08',
  '2026-12-18 23:59:59+08'
);
