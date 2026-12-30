-- One row per TikTok LIVE that sold (or listed) this shop's products, copied
-- daily from TikTok's Shop Analytics API. TikTok only keeps about 6 months,
-- so saving them here is what keeps older LIVEs viewable.
--
-- Every figure is TikTok's own. gmv_cents is TikTok's GMV for the LIVE, not
-- a sum of our orders, so it won't match the Sales page.
--
-- products / timeline are only fetched for LIVEs with sales. Shapes are
-- TikTokLiveProduct[] and TikTokLiveMinute[] in
-- src/server/integrations/marketplaces/tiktok-shop/live-analytics.ts.
--
-- Staff read only; writes go through the service-role client.
create table public.tiktok_lives (
  live_id text primary key,
  username text not null,
  title text not null default '',
  started_at timestamptz not null,
  ended_at timestamptz,
  gmv_cents bigint not null default 0,
  orders integer not null default 0,
  items_sold integer not null default 0,
  customers integer not null default 0,
  viewers integer not null default 0,
  views integer not null default 0,
  avg_view_seconds integer not null default 0,
  likes integer not null default 0,
  comments integer not null default 0,
  shares integer not null default 0,
  new_followers integer not null default 0,
  product_impressions integer not null default 0,
  product_clicks integer not null default 0,
  products jsonb,
  timeline jsonb,
  details_synced_at timestamptz,
  synced_at timestamptz not null default now()
);

create index tiktok_lives_started_at_idx on public.tiktok_lives (started_at desc);

alter table public.tiktok_lives enable row level security;

create policy "staff read tiktok lives"
  on public.tiktok_lives
  for select
  using (
    exists (
      select 1 from public.staff_users su
      where su.auth_user_id = (select auth.uid()) and su.is_active
    )
  );

-- Our own TikTok orders added up per LIVE, so the page can show sales minus
-- cancelled orders. TikTok stamps the LIVE's id (room_id) on every item
-- bought in a LIVE, which we already save in orders.platform_order_data;
-- it only started sending it in mid September 2026.
--
-- sale_price is what the item sold for, the same basis as TikTok's GMV.
-- Cancelled comes from orders.status, not TikTok's saved copy, since that
-- copy isn't refreshed when an order is cancelled on our side.
create function public.tiktok_live_order_totals(p_start timestamptz, p_end timestamptz)
returns table (
  live_id text,
  orders integer,
  sales_cents bigint,
  cancelled_orders integer,
  cancelled_cents bigint
)
language sql
stable
set search_path = ''
as $$
  select
    item ->> 'room_id',
    count(distinct o.id)::integer,
    coalesce(sum(round((item ->> 'sale_price')::numeric * 100)), 0)::bigint,
    (count(distinct o.id) filter (where o.status = 'cancelled'))::integer,
    coalesce(
      sum(round((item ->> 'sale_price')::numeric * 100))
        filter (where o.status = 'cancelled'),
      0
    )::bigint
  from public.orders o
  cross join lateral jsonb_array_elements(o.platform_order_data -> 'line_items') item
  where o.source = 'tiktok_shop'
    and o.placed_at >= p_start
    and o.placed_at < p_end
    and coalesce(item ->> 'room_id', '') not in ('', '0')
  group by 1
$$;

revoke execute on function public.tiktok_live_order_totals(timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.tiktok_live_order_totals(timestamptz, timestamptz)
  to service_role;
