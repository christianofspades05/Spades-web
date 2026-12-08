-- Gift cards: staff-issued store credit with a system-generated card number,
-- redeemable at checkout either for the whole order or alongside COD /
-- online payment for the remainder.
--
-- Money rules (see src/server/gift-cards/ and place-order.ts):
--   * Balances change ONLY through the functions below, each of which locks
--     the card row (FOR UPDATE) first, so two simultaneous checkouts can
--     never spend the same peso twice.
--   * A redemption starts 'held' (balance already debited). It becomes
--     'captured' once a real order exists (COD / gift-card-only orders right
--     away, online orders inside mint_checkout_order on the PAID webhook),
--     or 'released' (balance credited back) when the checkout never happens.
--   * Cancelling or failing an order restores the full debited amount
--     ('restored'), via a trigger so every cancel path is covered.
--   * debited_cents may exceed amount_cents: when the card covers the whole
--     order and leftover value is forfeited ("no change"), the leftover is
--     debited too and recorded as forfeited.
--
-- RLS on with no policies: only the service role (server code) can read or
-- write any of this.

alter type payment_provider add value if not exists 'gift_card';

create table gift_cards (
  id uuid primary key default gen_random_uuid(),
  -- Normalized: uppercase, no dashes/spaces. Displayed in groups of 4.
  code text not null unique check (code ~ '^[0-9A-Z]{16}$'),
  initial_cents integer not null check (initial_cents > 0),
  balance_cents integer not null check (balance_cents >= 0),
  status text not null default 'active' check (status in ('active', 'disabled')),
  recipient_name text,
  note text,
  created_by uuid references staff_users (id) on delete set null,
  created_at timestamptz not null default now(),
  disabled_at timestamptz,
  disabled_by uuid references staff_users (id) on delete set null,
  updated_at timestamptz not null default now(),
  check (balance_cents <= initial_cents)
);
create index gift_cards_created_at_idx on gift_cards (created_at desc);
create index gift_cards_created_by_idx on gift_cards (created_by);
create index gift_cards_disabled_by_idx on gift_cards (disabled_by);
alter table gift_cards enable row level security;

create table gift_card_redemptions (
  id uuid primary key default gen_random_uuid(),
  gift_card_id uuid not null references gift_cards (id) on delete restrict,
  -- Applied to the order total.
  amount_cents integer not null check (amount_cents > 0),
  -- Taken off the card balance (amount + any forfeited leftover).
  debited_cents integer not null,
  status text not null default 'held'
    check (status in ('held', 'captured', 'released', 'restored')),
  -- No FK: a reservation row is deleted once its order is minted.
  reservation_id uuid,
  order_id uuid references orders (id) on delete set null,
  -- Set only if a late payment arrived after the hold had been released
  -- and the card no longer had enough to cover it (see mint).
  shortfall_cents integer not null default 0,
  created_at timestamptz not null default now(),
  captured_at timestamptz,
  released_at timestamptz,
  restored_at timestamptz,
  check (debited_cents >= 0 and debited_cents + shortfall_cents >= amount_cents)
);
create index gift_card_redemptions_card_idx on gift_card_redemptions (gift_card_id, created_at desc);
create index gift_card_redemptions_order_idx on gift_card_redemptions (order_id);
create index gift_card_redemptions_reservation_idx on gift_card_redemptions (reservation_id);
create index gift_card_redemptions_held_idx on gift_card_redemptions (created_at) where status = 'held';
alter table gift_card_redemptions enable row level security;

alter table orders add column gift_card_cents integer not null default 0 check (gift_card_cents >= 0);
alter table checkout_reservations add column gift_card_cents integer not null default 0 check (gift_card_cents >= 0);

-- ---------------------------------------------------------------------------
-- hold_gift_card: lock the card, check it, debit it, record a 'held'
-- redemption. p_amount_cents is what the server computed against the card
-- balance it saw a moment earlier; if the balance moved since (another
-- checkout spent it), this refuses rather than applying a different amount
-- than the customer was shown.
-- ---------------------------------------------------------------------------
create or replace function hold_gift_card(
  p_code text,
  p_amount_cents integer,
  p_forfeit_leftover boolean
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c gift_cards%rowtype; v_debit integer; v_id uuid;
begin
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'gift_card_invalid_amount';
  end if;
  select * into c from gift_cards where code = p_code for update;
  if c.id is null then raise exception 'gift_card_not_found'; end if;
  if c.status <> 'active' then raise exception 'gift_card_disabled'; end if;
  if c.balance_cents < p_amount_cents then raise exception 'gift_card_balance_changed'; end if;
  v_debit := case when p_forfeit_leftover then c.balance_cents else p_amount_cents end;
  update gift_cards set balance_cents = balance_cents - v_debit, updated_at = now() where id = c.id;
  insert into gift_card_redemptions (gift_card_id, amount_cents, debited_cents, status)
  values (c.id, p_amount_cents, v_debit, 'held') returning id into v_id;
  return jsonb_build_object('redemptionId', v_id, 'giftCardId', c.id,
    'amountCents', p_amount_cents, 'debitedCents', v_debit);
end $$;

-- Gives a held redemption's debit back to its card. No-op unless 'held'.
create or replace function release_gift_card_redemption(p_redemption_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare r gift_card_redemptions%rowtype;
begin
  select * into r from gift_card_redemptions where id = p_redemption_id for update;
  if r.id is null or r.status <> 'held' then return false; end if;
  perform 1 from gift_cards where id = r.gift_card_id for update;
  update gift_cards set balance_cents = balance_cents + r.debited_cents, updated_at = now()
    where id = r.gift_card_id;
  update gift_card_redemptions set status = 'released', released_at = now() where id = r.id;
  return true;
end $$;

-- Release every held redemption for an online checkout that didn't happen.
create or replace function release_gift_card_for_reservation(p_reservation_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare rid uuid; n integer := 0;
begin
  for rid in select id from gift_card_redemptions
             where reservation_id = p_reservation_id and status = 'held' loop
    if release_gift_card_redemption(rid) then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Backstop (expire-unpaid-orders cron): after an hour, a hold is released
-- if it never got attached to anything (the server crashed mid-checkout)
-- or its checkout is no longer pending (released, or gone without an
-- order). A late payment can still re-take it inside mint_checkout_order.
create or replace function release_stale_gift_card_holds() returns integer
language plpgsql security definer set search_path = public as $$
declare rid uuid; n integer := 0;
begin
  for rid in select g.id from gift_card_redemptions g
             where g.status = 'held' and g.order_id is null
               and g.created_at < now() - interval '1 hour'
               and not exists (select 1 from checkout_reservations cr
                               where cr.id = g.reservation_id and cr.released_at is null) loop
    if release_gift_card_redemption(rid) then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Marks a redemption captured against a real order and records the gift
-- card portion as its own captured payment. If the hold had already been
-- released (a payment that arrived after its checkout expired), it is
-- re-debited from whatever the card still has; any gap is recorded as a
-- shortfall and noted on the order for staff.
create or replace function capture_gift_card_redemption(p_redemption_id uuid, p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r gift_card_redemptions%rowtype; c gift_cards%rowtype; v_take integer; v_short integer := 0;
begin
  select * into r from gift_card_redemptions where id = p_redemption_id for update;
  if r.id is null then raise exception 'gift_card_redemption_not_found'; end if;
  if r.status = 'captured' then
    return jsonb_build_object('amountCents', r.amount_cents, 'shortfallCents', r.shortfall_cents);
  end if;
  if r.status = 'restored' then raise exception 'gift_card_redemption_already_restored'; end if;
  if r.status = 'released' then
    select * into c from gift_cards where id = r.gift_card_id for update;
    v_take := least(c.balance_cents, r.debited_cents);
    v_short := greatest(0, r.amount_cents - v_take);
    update gift_cards set balance_cents = balance_cents - v_take, updated_at = now() where id = c.id;
    update gift_card_redemptions set debited_cents = greatest(v_take, amount_cents - v_short),
      shortfall_cents = v_short where id = r.id;
    if v_short > 0 then
      update orders set notes = trim(both from coalesce(notes, '') || E'\n' ||
        'Gift card shortfall: ₱' || to_char(v_short / 100.0, 'FM999,999,990.00') ||
        ' — the card was spent elsewhere before this payment arrived. Collect or write off.')
        where id = p_order_id;
    end if;
  end if;
  update gift_card_redemptions set status = 'captured', captured_at = now(), order_id = p_order_id
    where id = r.id;
  insert into payments (order_id, provider, provider_reference, status, amount_cents, idempotency_key, captured_at)
  values (p_order_id, 'gift_card'::payment_provider, r.gift_card_id::text, 'captured',
          r.amount_cents - v_short, 'giftcard:' || r.id::text, now())
  on conflict (idempotency_key) do nothing;
  return jsonb_build_object('amountCents', r.amount_cents, 'shortfallCents', v_short);
end $$;

-- Cancelled/failed order → the card gets back everything that was taken
-- off it for this order (forfeited leftover included), and the gift card
-- payment row is marked refunded.
create or replace function restore_gift_cards_for_order(p_order_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare r gift_card_redemptions%rowtype; n integer := 0; v_back integer;
begin
  for r in select * from gift_card_redemptions
           where order_id = p_order_id and status = 'captured' for update loop
    perform 1 from gift_cards where id = r.gift_card_id for update;
    -- Never push a balance above what the card was issued for.
    update gift_cards set
      balance_cents = least(initial_cents, balance_cents + (r.debited_cents)),
      updated_at = now()
    where id = r.gift_card_id;
    update gift_card_redemptions set status = 'restored', restored_at = now() where id = r.id;
    update payments set status = 'refunded', updated_at = now()
      where idempotency_key = 'giftcard:' || r.id::text;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function orders_restore_gift_cards_on_cancel() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('cancelled', 'failed') and old.status is distinct from new.status
     and new.gift_card_cents > 0 then
    perform restore_gift_cards_for_order(new.id);
  end if;
  return new;
end $$;

create trigger orders_restore_gift_cards_on_cancel
  after update of status on orders
  for each row execute function orders_restore_gift_cards_on_cancel();

-- ---------------------------------------------------------------------------
-- mint_checkout_order: identical to the live definition (0136) except
--   * orders.gift_card_cents is copied from the reservation,
--   * the online payment row is for what the customer actually paid online
--     (total minus the gift card part),
--   * the reservation's held gift card redemption is captured in the same
--     transaction, so the order and the card can't disagree.
-- ---------------------------------------------------------------------------
create or replace function mint_checkout_order(p_reservation_id uuid,p_payment jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare r checkout_reservations%rowtype; o orders%rowtype; item jsonb; gid uuid; begin
  perform pg_advisory_xact_lock(hashtextextended(p_reservation_id::text,92));
  select * into o from orders where source='storefront' and external_order_id=p_reservation_id::text;
  if o.id is not null then return jsonb_build_object('id',o.id,'orderNumber',o.order_number,'created',false); end if;
  select * into r from checkout_reservations where id=p_reservation_id for update;
  if r.id is null then raise exception 'Checkout reservation not found'; end if;
  insert into orders(customer_id,status,source,external_order_id,subtotal_cents,discount_cents,shipping_cents,total_cents,discount_id,
    shipping_address,is_cod,currency,brand,market_markup_percent,shipping_method,lalamove_info,customer_notes,has_pre_order_items,fbclid,ad_campaign_name,discount_breakdown,
    gift_card_cents)
  values(r.customer_id,'paid','storefront',r.id::text,r.subtotal_cents,r.discount_cents,r.shipping_cents,r.total_cents,r.discount_id,
    r.shipping_address,false,r.currency,r.brand,r.market_markup_percent,r.shipping_method,r.lalamove_info,r.customer_notes,
    exists(select 1 from jsonb_array_elements(r.items) x where (x->>'isPreOrder')::boolean),r.fbclid,r.ad_campaign_name,r.discount_breakdown,
    r.gift_card_cents) returning * into o;
  for item in select * from jsonb_array_elements(r.items) loop
    insert into order_items(order_id,variant_id,product_name_snapshot,variant_label_snapshot,sku_snapshot,unit_price_cents,quantity,
      line_subtotal_cents,line_discount_cents,line_total_cents,is_pre_order,charged_product_cents,charged_discount_cents,unit_cost_cents_snapshot,
      creator_commission_bps)
    values(o.id,(item->>'variantId')::uuid,item->>'productNameSnapshot',item->>'variantLabelSnapshot',item->>'skuSnapshot',
      (item->>'unitPriceCents')::integer,(item->>'quantity')::integer,(item->>'lineSubtotalCents')::integer,
      (item->>'lineDiscountCents')::integer,(item->>'lineTotalCents')::integer,coalesce((item->>'isPreOrder')::boolean,false),
      (item->>'chargedProductCents')::integer,(item->>'chargedDiscountCents')::integer,(item->>'unitCostCentsSnapshot')::integer,
      (item->>'creatorCommissionBps')::integer);
    if item->>'variantId' is not null and not coalesce((item->>'isPreOrder')::boolean,false) then
      perform commit_variant_stock((item->>'variantId')::uuid,(item->>'quantity')::integer,'main','order',o.id);
    end if;
  end loop;
  insert into payments(order_id,provider,provider_reference,status,amount_cents,idempotency_key,captured_at,charged_currency,charged_amount_cents,raw_payload)
  values(o.id,(p_payment->>'provider')::payment_provider,p_payment->>'providerReference','captured',r.total_cents-r.gift_card_cents,
    'checkout:'||r.id::text,now(),p_payment->>'chargedCurrency',(p_payment->>'chargedAmountCents')::integer,p_payment->'rawPayload');
  for gid in select id from gift_card_redemptions where reservation_id=r.id and status in ('held','released') loop
    perform capture_gift_card_redemption(gid,o.id);
  end loop;
  if r.discount_id is not null then update discounts set times_used=times_used+1 where id=r.discount_id; end if;
  delete from checkout_reservations where id=r.id;
  return jsonb_build_object('id',o.id,'orderNumber',o.order_number,'created',true);
end $$;

-- Server-only: nobody but the service role may call any of these.
revoke all on function hold_gift_card(text, integer, boolean) from public, anon, authenticated;
revoke all on function release_gift_card_redemption(uuid) from public, anon, authenticated;
revoke all on function release_gift_card_for_reservation(uuid) from public, anon, authenticated;
revoke all on function release_stale_gift_card_holds() from public, anon, authenticated;
revoke all on function capture_gift_card_redemption(uuid, uuid) from public, anon, authenticated;
revoke all on function restore_gift_cards_for_order(uuid) from public, anon, authenticated;
revoke all on function orders_restore_gift_cards_on_cancel() from public, anon, authenticated;
revoke all on function mint_checkout_order(uuid, jsonb) from public, anon, authenticated;
grant execute on function hold_gift_card(text, integer, boolean) to service_role;
grant execute on function release_gift_card_redemption(uuid) to service_role;
grant execute on function release_gift_card_for_reservation(uuid) to service_role;
grant execute on function release_stale_gift_card_holds() to service_role;
grant execute on function capture_gift_card_redemption(uuid, uuid) to service_role;
grant execute on function restore_gift_cards_for_order(uuid) to service_role;
grant execute on function mint_checkout_order(uuid, jsonb) to service_role;
