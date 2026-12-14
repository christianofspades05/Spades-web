-- 2nd-purchase email: a lifecycle automation that nudges first-time buyers
-- toward a second order with a per-recipient "10% off, up to ₱100" code.
-- Sent by src/routes/api/cron/second-purchase.ts (daily, cron-job.org),
-- 7 days after the first order for Metro Manila/Luzon and 14 days for
-- Visayas/Mindanao (longer delivery), once that order is delivered.

-- 1. Percentage discounts can now be capped at an amount ("10% off, up to
--    ₱100"). Enforced in server/cart/discount.ts, which both the cart and
--    place-order use, so the cap always holds server-side.
alter table discounts
  add column max_discount_cents integer
    check (max_discount_cents is null or max_discount_cents > 0);

-- discounts_with_status (admin Discounts list/edit) lists its columns
-- explicitly; append the new one (CREATE OR REPLACE only allows adding
-- columns at the end).
create or replace view discounts_with_status as
select
  id, code, type, value, scope, scope_ids, min_subtotal_cents, max_uses,
  max_uses_per_customer, times_used, starts_at, ends_at, is_active,
  created_at, updated_at, kind, title, excluded_collection_ids,
  email_automation_id, max_discounted_items, excludes_free_shipping,
  stacks_with_sale, min_quantity, gift_collection_ids,
  case
    when not is_active then 'inactive'
    when starts_at is not null and starts_at > now() then 'scheduled'
    when (ends_at is not null and ends_at < now())
      or (max_uses is not null and times_used >= max_uses) then 'expired'
    else 'active'
  end as status,
  max_discount_cents
from discounts d;

-- 2. New automation event type.
alter table email_automations drop constraint email_automations_event_type_check;
alter table email_automations add constraint email_automations_event_type_check
  check (event_type in (
    'welcome', 'abandoned_cart', 'post_purchase_review', 'birthday',
    'second_purchase'
  ));

-- One send per customer, ever.
alter table customers add column second_purchase_emailed_at timestamptz;

-- 3. Template discount (never redeemable itself: inactive; the cron mints a
--    fresh single-use code per recipient from its type/value/cap) and the
--    automation row, seeded inactive so staff can review it before it
--    starts sending.
with template as (
  insert into discounts (
    kind, scope, title, code, type, value, max_discount_cents,
    max_uses_per_customer, is_active
  ) values (
    'code', 'all', '2nd order 10% off', 'SECONDORDER-TEMPLATE', 'percentage',
    10, 10000, 1, false
  )
  returning id
)
insert into email_automations (
  event_type, name, is_active, subject, blocks, discount_id, delay_hours
)
select
  'second_purchase',
  '2nd purchase (10% off, up to ₱100)',
  false,
  'A thank-you for your first order: 10% off your next one',
  '[
    {"type": "heading", "text": "Ready for round two?"},
    {"type": "text", "text": "Hi {{customerFirstName}}, thanks again for your first order with us. Here''s 10% off your next one — just for you."},
    {"type": "discount_code"},
    {"type": "button", "buttonLabel": "Shop now", "buttonUrl": "{{shopUrl}}"},
    {"type": "text", "text": "One use only. Applies to your whole order, up to ₱100 off."}
  ]'::jsonb,
  template.id,
  168
from template;
