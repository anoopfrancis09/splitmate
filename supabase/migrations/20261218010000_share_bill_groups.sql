-- Existing groups stay private. Only the owner's existing write policies
-- can change the list of viewers. A guest name never grants access.
alter table public.bill_groups
  add column if not exists shared_with uuid[] not null default '{}';

create index if not exists bill_groups_shared_with_idx
  on public.bill_groups using gin (shared_with);

drop policy if exists "Invited accounts can read bill groups" on public.bill_groups;
create policy "Invited accounts can read bill groups"
  on public.bill_groups for select to authenticated
  using (shared_with @> array[(select auth.uid())]);

-- Resolve only an exact handle. Check the login identity as well because
-- profile owners can edit their own username.
create or replace function public.find_splitmate_account(handle text)
returns table (id uuid, username text)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.username
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.username = lower(trim(handle))
    and u.email = p.username || '@splitmate.local'
    and auth.uid() is not null;
$$;

revoke all on function public.find_splitmate_account(text) from public, anon;
grant execute on function public.find_splitmate_account(text) to authenticated;
