-- The buyer's own return parcel tracking. A TikTok Shop buyer return
-- (received order, customer decides to send it back) ships under a NEW
-- tracking number and courier that TikTok reports on the return record
-- (return_tracking_number / return_provider_name) once the buyer ships it.
-- A failed delivery keeps the order's original shipment tracking, so these
-- stay null for those. Filled by the marketplace return sync; shown on
-- Returns Management (Incoming Returns and Returned Items).
alter table public.returns
  add column if not exists return_tracking_number text,
  add column if not exists return_carrier text;
