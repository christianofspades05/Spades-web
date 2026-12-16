-- A TikTok/Shopee order imported while its item was already at 0 stock
-- can't take stock (commit_variant_stock fails the quantity_on_hand >= 0
-- check, logged as sync_logs 'commit_stock_on_import'). When that order is
-- later cancelled — usually *because* it was out of stock — stock must not
-- be put back for it, or it creates units that don't exist and invites
-- more oversold orders. This flag records the failed commit per line; a
-- cancellation skips flagged lines only while the order hasn't shipped
-- (once shipped, the unit physically existed and comes back).
alter table order_items
  add column stock_commit_failed boolean not null default false;

-- Backfill from past failed commits, for orders not yet cancelled (the
-- already-cancelled ones were restocked under the old behavior).
update order_items oi
set stock_commit_failed = true
from sync_logs l, orders o
where l.operation = 'commit_stock_on_import'
  and l.status = 'failed'
  and (l.detail->>'orderId')::uuid = oi.order_id
  and (l.detail->>'variantId')::uuid = oi.variant_id
  and o.id = oi.order_id
  and o.status not in ('cancelled', 'refunded', 'failed');
