-- Cronograma sync. Run once in the Supabase SQL editor of an empty project.
-- Every record of every kind is one row; `collection` says which kind it is.
-- Deletions stay as rows marked `deleted`, so other devices don't bring items back.

create table public.records (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  collection text        not null check (collection in
    ('tasks', 'tags', 'dependencies', 'time_logs', 'work_sessions', 'day_events', 'meal_slots', 'occurrences', 'settings')),
  id         text        not null,
  data       jsonb,
  deleted    boolean     not null default false,
  edited_at  timestamptz not null,
  seq        bigint      not null,
  primary key (user_id, collection, id)
);
create index records_user_seq on public.records (user_id, seq);

-- The last sequence number handed out to each user.
create table public.sync_counters (
  user_id uuid   primary key default auth.uid() references auth.users (id) on delete cascade,
  seq     bigint not null default 0
);

alter table public.records enable row level security;
alter table public.sync_counters enable row level security;

create policy records_read   on public.records for select to authenticated using (user_id = auth.uid());
create policy records_add    on public.records for insert to authenticated with check (user_id = auth.uid());
create policy records_change on public.records for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy counters_read   on public.sync_counters for select to authenticated using (user_id = auth.uid());
create policy counters_add    on public.sync_counters for insert to authenticated with check (user_id = auth.uid());
create policy counters_change on public.sync_counters for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on public.records, public.sync_counters from anon, authenticated;
grant select, insert, update on public.records, public.sync_counters to authenticated;

-- Saves a batch of changes and returns how each of those records now stands.
-- The newer edit wins; an edit time can never be later than the server's clock.
-- Locking the user's counter makes writes take turns, so a device asking for
-- "everything after N" can't miss a change that was still being saved.
create function public.push_changes(changes jsonb)
returns setof public.records
language plpgsql
security invoker
set search_path = public
as $$
declare
  me uuid := auth.uid();
  next_seq bigint;
  change jsonb;
  edited timestamptz;
  stored public.records;
begin
  if me is null then
    raise exception 'Not signed in';
  end if;

  insert into sync_counters (user_id) values (me) on conflict (user_id) do nothing;
  select c.seq into next_seq from sync_counters c where c.user_id = me for update;

  for change in select * from jsonb_array_elements(changes) loop
    edited := least((change ->> 'edited_at')::timestamptz, now());

    select * into stored from records r
      where r.user_id = me and r.collection = change ->> 'collection' and r.id = change ->> 'id';

    if not found or edited > stored.edited_at then
      next_seq := next_seq + 1;
      insert into records (user_id, collection, id, data, deleted, edited_at, seq)
      values (me, change ->> 'collection', change ->> 'id', change -> 'data',
              coalesce((change ->> 'deleted')::boolean, false), edited, next_seq)
      on conflict (user_id, collection, id) do update
        set data = excluded.data, deleted = excluded.deleted, edited_at = excluded.edited_at, seq = excluded.seq
      returning * into stored;
    end if;

    return next stored;
  end loop;

  update sync_counters c set seq = next_seq where c.user_id = me;
end;
$$;

revoke execute on function public.push_changes(jsonb) from public, anon;
grant execute on function public.push_changes(jsonb) to authenticated;

-- Live updates: tell signed-in devices when their rows change.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.records;
  end if;
end $$;
