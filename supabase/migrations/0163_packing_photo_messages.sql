-- One row per TikTok Shop order whose packing photo was (or is being) sent
-- to the buyer in TikTok chat. Shipmate takes the photo when an order's last
-- item is scanned and posts it to /api/shipmate/packing-photo.
--
-- unique (order_id) is what guarantees a buyer is messaged once: a send
-- claims the row first. The message ids are saved as each step succeeds, so
-- retrying a half-finished send never repeats the part that went through.
--
-- No buyer chat content or TikTok user id is stored. Staff read only;
-- writes go through the service-role client.
create table public.packing_photo_messages (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders (id) on delete cascade,
  status text not null check (status in ('sending', 'sent', 'failed')),
  text_message_id text,
  image_message_id text,
  error text,
  attempted_at timestamptz not null default now(),
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.packing_photo_messages enable row level security;

create policy "staff read packing photo messages"
  on public.packing_photo_messages
  for select
  using (
    exists (
      select 1 from public.staff_users su
      where su.auth_user_id = (select auth.uid()) and su.is_active
    )
  );
