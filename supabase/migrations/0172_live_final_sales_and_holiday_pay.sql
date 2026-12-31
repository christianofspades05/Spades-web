-- Real LIVE sales now only leave out orders cancelled within 3 days after
-- the LIVE ended, so the number (and the seller's bonus) is final after that.
-- Failed deliveries and returns no longer lower it: TikTok reports a failed
-- delivery as a cancelled order with 'Package delivery failed'.
--
-- An order bought in a LIVE we haven't saved yet counts from when it was
-- placed.
create or replace function public.tiktok_live_order_totals(p_start timestamptz, p_end timestamptz)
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
    i.room_id,
    count(distinct i.order_id)::integer,
    coalesce(sum(i.cents), 0)::bigint,
    (count(distinct i.order_id) filter (where i.cancelled))::integer,
    coalesce(sum(i.cents) filter (where i.cancelled), 0)::bigint
  from (
    select
      item ->> 'room_id' as room_id,
      o.id as order_id,
      round((item ->> 'sale_price')::numeric * 100) as cents,
      o.status = 'cancelled'
        and o.cancellation_detail is distinct from 'Package delivery failed'
        and coalesce(o.cancelled_at, o.placed_at)
          <= coalesce(l.ended_at, l.started_at, o.placed_at) + interval '3 days'
        as cancelled
    from public.orders o
    cross join lateral jsonb_array_elements(o.platform_order_data -> 'line_items') item
    left join public.tiktok_lives l on l.live_id = item ->> 'room_id'
    where o.source = 'tiktok_shop'
      and o.placed_at >= p_start
      and o.placed_at < p_end
      and coalesce(item ->> 'room_id', '') not in ('', '0')
  ) i
  group by 1
$$;

-- LIVE sellers share the staff payroll's holidays (attendance_day_marks).
-- false = this seller earns normal pay on holidays, like
-- payroll_employees.holiday_pay.
alter table public.live_sellers
  add column holiday_pay boolean not null default true;
