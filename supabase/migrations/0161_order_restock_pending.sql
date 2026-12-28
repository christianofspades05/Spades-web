-- Hold restock on marketplace cancellations whose parcel already left the
-- shelf. When TikTok Shop / Shopee cancel an order that staff had already
-- packed (or the courier already picked up), the units are sealed in a
-- parcel or on their way back — not sellable. Putting them straight back
-- into stock let the storefront sell units nobody could find, which then
-- got cancelled as out of stock.
--
-- Non-null = the cancellation skipped the restock and staff still need to
-- confirm what physically came back (admin "Parcel back — add to stock",
-- which restocks the returned units, records the rest as missing, and
-- clears this). Null = nothing pending.
alter table public.orders
  add column restock_pending_since timestamptz;

create index orders_restock_pending_since_idx
  on public.orders (restock_pending_since)
  where restock_pending_since is not null;
