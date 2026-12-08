-- Customers buy gift cards on the storefront (₱1,000 / 2,000 / 3,000 /
-- 5,000), paid online through Xendit. A purchase row is created when they
-- start paying; only once Xendit confirms payment (webhook, or the cron's
-- live re-check) does mint_gift_card_purchase create the actual card and
-- the code gets emailed. Nothing is reserved while pending, so an abandoned
-- purchase simply stays 'pending' / becomes 'expired'.
--
-- A gift card purchase is NOT an order: Sales/Profit count the order the
-- card is later spent on, so selling the card itself isn't counted twice.
--
-- RLS on with no policies: service role only.

create table gift_card_purchases (
  id uuid primary key default gen_random_uuid(),
  amount_cents integer not null check (amount_cents > 0),
  buyer_name text not null,
  buyer_email text not null,
  recipient_name text,
  recipient_email text,
  message text,
  status text not null default 'pending' check (status in ('pending', 'paid', 'expired')),
  xendit_payment_id text,
  payment_provider payment_provider,
  provider_reference text,
  gift_card_id uuid unique references gift_cards (id) on delete restrict,
  email_sent_at timestamptz,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  expired_at timestamptz
);
create index gift_card_purchases_pending_idx on gift_card_purchases (created_at) where status = 'pending';
alter table gift_card_purchases enable row level security;

-- Creates the card for a paid purchase. Idempotent: a retried webhook (or
-- the cron recovering a lost one) gets back the card already made. A
-- payment that lands after the purchase was marked expired still gets its
-- card. p_code comes from the server's random generator; a clash with an
-- existing card raises unique_violation and the server retries.
create or replace function mint_gift_card_purchase(
  p_purchase_id uuid,
  p_code text,
  p_provider payment_provider,
  p_reference text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p gift_card_purchases%rowtype; c gift_cards%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_purchase_id::text, 150));
  select * into p from gift_card_purchases where id = p_purchase_id for update;
  if p.id is null then raise exception 'gift_card_purchase_not_found'; end if;
  if p.gift_card_id is not null then
    select * into c from gift_cards where id = p.gift_card_id;
    return jsonb_build_object('giftCardId', c.id, 'code', c.code, 'created', false);
  end if;
  insert into gift_cards (code, initial_cents, balance_cents, recipient_name, note)
  values (p_code, p.amount_cents, p.amount_cents,
          coalesce(nullif(p.recipient_name, ''), p.buyer_name),
          'Bought online by ' || p.buyer_name || ' (' || p.buyer_email || ')')
  returning * into c;
  update gift_card_purchases set status = 'paid', paid_at = now(), gift_card_id = c.id,
    payment_provider = p_provider, provider_reference = p_reference
  where id = p.id;
  return jsonb_build_object('giftCardId', c.id, 'code', c.code, 'created', true);
end $$;

revoke all on function mint_gift_card_purchase(uuid, text, payment_provider, text) from public, anon, authenticated;
grant execute on function mint_gift_card_purchase(uuid, text, payment_provider, text) to service_role;
