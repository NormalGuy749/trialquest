-- One row for each account: the same state that the browser of a visitor keeps (src/static/store.js).
create table public.progress (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 1000000),
  -- It goes up by one with every change, so that two devices never overwrite each other.
  version integer not null default 1 check (version > 0),
  updated_at timestamptz not null default now()
);

-- Everybody can reach this table from the browser. These rules are what keeps each account apart.
alter table public.progress enable row level security;

create policy "Read your own progress" on public.progress
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Create your own progress" on public.progress
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Change your own progress" on public.progress
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.progress from anon, authenticated;
grant select, insert (data, version), update (data, version, updated_at) on public.progress to authenticated;

-- It deletes the account of whoever calls it, and nobody else's. Their row of progress goes with it.
-- This way the web server never needs the secret key, which can read every account.
create function public.delete_account() returns void
  language sql security definer set search_path = ''
  as $$ delete from auth.users where id = (select auth.uid()) $$;

revoke execute on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;
