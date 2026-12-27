-- Cronograma instant alerts. Run once in the Supabase SQL editor, after 001.
-- One row for each phone that wants to hear about changes at once.
create table public.devices (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  token      text        not null check (length(token) < 4096),
  created_at timestamptz not null default now(),
  primary key (user_id, token)
);

alter table public.devices enable row level security;

create policy devices_read   on public.devices for select to authenticated using (user_id = auth.uid());
create policy devices_add    on public.devices for insert to authenticated with check (user_id = auth.uid());
create policy devices_remove on public.devices for delete to authenticated using (user_id = auth.uid());

revoke all on public.devices from anon, authenticated;
grant select, insert, delete on public.devices to authenticated;
