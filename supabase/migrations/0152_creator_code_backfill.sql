-- -----------------------------------------------------------------------------
-- Credit orders that used a creator's code before the code was assigned.
--
-- creator_capture_attribution (0091/0138) only runs when an order is
-- inserted, so an order placed with a code that wasn't assigned to a
-- creator yet was never credited (e.g. JORDIE777, fixed by hand 2026-12-09).
-- This function credits those orders for every active code of one creator.
-- The server calls it after "Assign code" and on "Recheck commissions".
--
-- Same rules as checkout:
-- - storefront orders on the assignment's brand, with discount_cents > 0
-- - per-line rate: lines already on sale (discounted beyond the code's own
--   percentage) earn sale_commission_bps, the rest commission_bps
-- - reconcile_creator_order (0135) then computes revenue/commission/holds;
--   cancelled orders end up REVERSED with 0 commission.
-- Idempotent: orders that already have an attribution are skipped.
-- -----------------------------------------------------------------------------

create or replace function backfill_creator_code_orders(p_creator_id uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare r record; n integer := 0;
begin
  for r in
    select o.id as order_id, ca.id as assignment_id, ca.creator_id, d.code,
      ca.commission_bps, ca.sale_commission_bps, ca.hold_days,
      case when d.type = 'percentage' then d.value::numeric / 100 else null end as code_pct
    from creator_discount_assignments ca
    join creators c on c.id = ca.creator_id
    join discounts d on d.id = ca.discount_id
    join orders o on o.discount_id = ca.discount_id
    where ca.creator_id = p_creator_id
      and ca.is_active and c.is_active and d.kind = 'code'
      and o.source = 'storefront' and o.brand = ca.brand
      and o.discount_cents > 0
      and not exists (select 1 from order_creator_attributions x where x.order_id = o.id)
    order by o.placed_at
  loop
    insert into order_creator_attributions(order_id, creator_id, assignment_id, code_snapshot,
      commission_bps, hold_days, attribution_type)
    values (r.order_id, r.creator_id, r.assignment_id, r.code, r.commission_bps, r.hold_days, 'code');

    update order_items oi
       set creator_commission_bps = case
         when r.code_pct is not null and oi.charged_product_cents > 0
          and oi.charged_discount_cents::numeric / oi.charged_product_cents > r.code_pct + 0.005
         then r.sale_commission_bps else r.commission_bps end
     where oi.order_id = r.order_id and oi.creator_commission_bps is null;

    perform reconcile_creator_order(r.order_id);
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function backfill_creator_code_orders(uuid) from public, anon, authenticated;
grant execute on function backfill_creator_code_orders(uuid) to service_role;
