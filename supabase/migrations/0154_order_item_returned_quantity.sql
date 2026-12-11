-- Failed-delivery returns: how many units of each line actually came back
-- from the courier. Staff tick the returned items when cancelling an order
-- as "Failed delivery"; anything not ticked was lost in transit (3PL
-- couriers sometimes keep items on the way back) and is not restocked.
-- null = never checked (every order cancelled before this, and every
-- cancel with another reason).
alter table public.order_items
  add column returned_quantity integer
    check (returned_quantity is null or returned_quantity >= 0);
