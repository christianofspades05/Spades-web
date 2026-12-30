-- Different-item returns (a Spades item swapped for trash, perfume, old
-- clothes...) get claimed with the courier / platform just like missing
-- items, so staff can mark them reported too. Only meaningful on rows with
-- outcome = 'wrong'; set_returned_item_check leaves these columns alone.
alter table public.returned_item_checks
  add column reported boolean not null default false,
  add column reported_at timestamptz,
  add column reported_by uuid references public.staff_users (id) on delete set null;

create index returned_item_checks_reported_by_idx
  on public.returned_item_checks (reported_by);
