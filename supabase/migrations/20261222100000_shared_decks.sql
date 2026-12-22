-- Decks that a student shares with a link: the questions of one game, with the sentences of the notes that prove them.
create table public.shared_decks (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 60),
  questions jsonb not null check (
    jsonb_typeof(questions) = 'array' and jsonb_array_length(questions) between 1 and 20 and octet_length(questions::text) <= 100000
  ),
  created_at timestamptz not null default now()
);
create index shared_decks_owner on public.shared_decks (owner);

alter table public.shared_decks enable row level security;

-- Only the owner sees the list of their decks. Everybody else reaches one deck at a time, by its id, through shared_deck().
create policy "Read your own decks" on public.shared_decks
  for select to authenticated using ((select auth.uid()) = owner);
create policy "Share your own decks" on public.shared_decks
  for insert to authenticated with check ((select auth.uid()) = owner);
create policy "Stop sharing your own decks" on public.shared_decks
  for delete to authenticated using ((select auth.uid()) = owner);

revoke all on public.shared_decks from anon, authenticated;
grant select (id, title, created_at), insert (title, questions), delete on public.shared_decks to authenticated;

-- A deck lasts 30 days. Before a new one, an account's old decks are deleted, and at most 20 stay.
create function public.limit_decks() returns trigger
  language plpgsql security definer set search_path = ''
  as $$
begin
  delete from public.shared_decks where owner = new.owner and created_at < now() - interval '30 days';
  if (select count(*) from public.shared_decks where owner = new.owner) >= 20 then
    raise exception 'You can share up to 20 decks' using errcode = '54000';
  end if;
  return new;
end
$$;
create trigger shared_decks_limit before insert on public.shared_decks for each row execute function public.limit_decks();

-- Whoever has the link can read that one deck, with or without an account.
create function public.shared_deck(deck uuid) returns table (title text, questions jsonb)
  language sql security definer set search_path = ''
  as $$ select d.title, d.questions from public.shared_decks d where d.id = deck and d.created_at > now() - interval '30 days' $$;

revoke execute on function public.shared_deck(uuid) from public;
grant execute on function public.shared_deck(uuid) to anon, authenticated;
