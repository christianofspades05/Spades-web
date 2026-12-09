-- Available sizes on product cards + "My size" filter, run as an A/B test
-- (ff_card_sizes, Dec 17–31 2026). See src/lib/storefront/card-sizes.ts and
-- src/lib/experiments/card-sizes.ts.

-- 1. Per-size availability on the storefront listing view, so /products,
--    search and "You may also like" cards get sizes in the same query (no
--    per-card requests) and the size filter runs server-side on this column.
--
--    sizes = [{"size":"L","available":true,"low":false,"left":null,"preorder":false}, ...]
--    - size: normalized label (XXL -> 2XL, XXXL -> 3XL), active variants only
--    - available: real stock (summed across locations) > 0, or pre-order open
--    - low/left: 1-2 real pieces left (left = that count, else null)
--    - preorder: available only through pre-order
--    Ordered by the lowest product_variants.sort_order for that size; the
--    app re-sorts S -> 3XL anyway.
--
--    Must stay the LAST column — CREATE OR REPLACE VIEW matches by ordinal
--    position (see 0049/0051/0088).
create or replace view storefront_product_listing
with (security_invoker = true) as
select
  p.id,
  p.slug,
  p.name,
  p.description,
  p.product_type,
  p.images,
  p.tags,
  p.created_at,
  p.updated_at,
  coalesce(v.min_price_cents, 0) as min_price_cents,
  coalesce(v.total_stock, 0) as total_stock,
  regexp_replace(lower(p.name), '[^a-z0-9]', '', 'g') as name_search,
  p.brand,
  coalesce(v.has_pre_order_stock, false) as has_pre_order_stock,
  coalesce(s.sizes, '[]'::jsonb) as sizes
from products p
left join lateral (
  select
    min(pv.price_cents) as min_price_cents,
    sum(coalesce(inv.quantity_available, 0)) as total_stock,
    bool_or(pv.is_pre_order and pv.pre_order_available > 0) as has_pre_order_stock
  from product_variants pv
  left join inventory inv on inv.variant_id = pv.id
  where pv.product_id = p.id and pv.is_active = true
) v on true
left join lateral (
  select jsonb_agg(
    jsonb_build_object(
      'size', by_size.size,
      'available', by_size.qty > 0 or by_size.preorder,
      'low', by_size.qty between 1 and 2,
      'left', case when by_size.qty between 1 and 2 then by_size.qty end,
      'preorder', by_size.qty <= 0 and by_size.preorder
    )
    order by by_size.sort_order nulls last, by_size.size
  ) as sizes
  from (
    select
      per_variant.size,
      sum(per_variant.qty) as qty,
      bool_or(per_variant.preorder) as preorder,
      min(per_variant.sort_order) as sort_order
    from (
      select
        case
          when upper(trim(pv.size)) ~ '^X{2,}L$'
            then (length(upper(trim(pv.size))) - 1)::text || 'XL'
          else upper(trim(pv.size))
        end as size,
        greatest(
          (select coalesce(sum(inv.quantity_available), 0)
             from inventory inv where inv.variant_id = pv.id),
          0
        ) as qty,
        (pv.is_pre_order and pv.pre_order_available > 0) as preorder,
        pv.sort_order
      from product_variants pv
      where pv.product_id = p.id
        and pv.is_active = true
        and nullif(trim(pv.size), '') is not null
    ) per_variant
    group by per_variant.size
  ) by_size
) s on true
where p.status = 'active';

grant select on storefront_product_listing to anon, authenticated;

-- 2. Experiment switch. One row per experiment; is_killed = everyone sees
--    variant A immediately (no deploy). Public read (the storefront reads it
--    with the anon client), staff write through the service-role client.
create table storefront_experiments (
  key text primary key,
  is_killed boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid null
);
alter table storefront_experiments enable row level security;
create policy storefront_experiments_public_read
  on storefront_experiments for select to anon, authenticated using (true);
insert into storefront_experiments (key) values ('card_sizes');

-- 3. Which group a visitor/order was in. Also written into
--    storefront_visits.metadata.ab_card_sizes; the plain column + partial
--    index keeps the A/B report fast on this ~3.4M-row table. No CHECK
--    constraint here: validating it would scan every row under an
--    exclusive lock; the server only ever writes 'A'/'B' (track.ts).
alter table storefront_visits add column ab_card_sizes text;
create index storefront_visits_ab_card_sizes_idx
  on storefront_visits (ab_card_sizes, created_at)
  where ab_card_sizes is not null;

alter table orders add column ab_card_sizes text
  check (ab_card_sizes in ('A', 'B'));
alter table checkout_reservations add column ab_card_sizes text
  check (ab_card_sizes in ('A', 'B'));

-- Online payments: the order is minted later from the reservation by
-- mint_checkout_order. Copy the group across here instead of rewriting
-- that function (the reservation still exists when the order is inserted).
create or replace function orders_copy_reservation_ab_card_sizes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.ab_card_sizes is null
     and new.source = 'storefront'
     and new.external_order_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  then
    select r.ab_card_sizes into new.ab_card_sizes
    from checkout_reservations r
    where r.id = new.external_order_id::uuid;
  end if;
  return new;
end $$;

create trigger orders_copy_reservation_ab_card_sizes
  before insert on orders
  for each row execute function orders_copy_reservation_ab_card_sizes();

-- 4. A vs B report for the admin page. Service-role only.
create or replace function ab_card_sizes_report(p_start timestamptz, p_end timestamptz)
returns table (
  variant text,
  visitors bigint,
  product_views bigint,
  add_to_cart_visitors bigint,
  checkout_visitors bigint,
  orders bigint,
  revenue_cents bigint,
  size_filter_visitors bigint,
  size_chip_clicks bigint
)
language sql
stable
set search_path = public
as $$
  with v as (
    select visitor_id, event_type, ab_card_sizes
    from storefront_visits
    where ab_card_sizes is not null
      and created_at >= p_start and created_at < p_end
  ),
  ev as (
    select
      ab_card_sizes as variant,
      count(distinct visitor_id) as visitors,
      count(*) filter (where event_type = 'product_view') as product_views,
      count(distinct visitor_id) filter (where event_type = 'checkout_start') as add_to_cart_visitors,
      count(distinct visitor_id) filter (where event_type = 'checkout_view') as checkout_visitors,
      count(distinct visitor_id) filter (where event_type = 'size_filter_set') as size_filter_visitors,
      count(*) filter (where event_type = 'size_chip_click') as size_chip_clicks
    from v
    group by ab_card_sizes
  ),
  o as (
    select ab_card_sizes as variant, count(*) as orders, sum(total_cents) as revenue_cents
    from orders
    where ab_card_sizes is not null
      and status not in ('cancelled', 'failed')
      and created_at >= p_start and created_at < p_end
    group by ab_card_sizes
  )
  select
    g.variant,
    coalesce(ev.visitors, 0),
    coalesce(ev.product_views, 0),
    coalesce(ev.add_to_cart_visitors, 0),
    coalesce(ev.checkout_visitors, 0),
    coalesce(o.orders, 0),
    coalesce(o.revenue_cents, 0),
    coalesce(ev.size_filter_visitors, 0),
    coalesce(ev.size_chip_clicks, 0)
  from (values ('A'), ('B')) g(variant)
  left join ev on ev.variant = g.variant
  left join o on o.variant = g.variant
  order by g.variant;
$$;

revoke all on function ab_card_sizes_report(timestamptz, timestamptz) from public, anon, authenticated;
