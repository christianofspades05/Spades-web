-- Orders staff need to phone the customer about (e.g. an item ran out and
-- the customer must pick another size or drop it). An order is on the
-- admin "To Call" list while call_needed_since is set; each unanswered
-- call is one order_call_attempts row. After 3 unanswered attempts staff
-- may cancel the order.

alter table orders
  add column call_needed_since timestamptz,
  add column call_reason text check (char_length(call_reason) <= 500);

create index orders_call_needed_since_idx
  on orders (call_needed_since)
  where call_needed_since is not null;

create table order_call_attempts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now()
);

create index order_call_attempts_order_id_idx
  on order_call_attempts (order_id, created_at);
create index order_call_attempts_created_by_idx
  on order_call_attempts (created_by);

-- Read and written only through admin server functions (service role).
alter table order_call_attempts enable row level security;
