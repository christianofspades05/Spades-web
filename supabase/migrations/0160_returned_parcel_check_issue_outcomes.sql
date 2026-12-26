-- Returned Items checklist: two more outcomes for a parcel that arrived but
-- isn't right, alongside 'received' (arrived complete) and 'no_parcel'
-- (refund only, nothing shipped back):
--   'missing_items' — parcel arrived with some units missing. The missing
--     lines/quantities are recorded in order_missing_items (0158), so they
--     show on the Missing Items page too.
--   'wrong_items'   — parcel arrived with different items than were sold;
--     the note says what came back instead.
-- Any non-null outcome means the parcel was checked.
alter table public.returned_parcel_checks
  drop constraint returned_parcel_checks_outcome_check;

alter table public.returned_parcel_checks
  add constraint returned_parcel_checks_outcome_check
  check (
    outcome is null
    or outcome in ('received', 'missing_items', 'wrong_items', 'no_parcel')
  );
