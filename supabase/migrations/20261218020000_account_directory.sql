-- Expose only other SplitMate handles to signed-in users. Keep profile RLS intact.
create or replace function public.list_splitmate_usernames()
returns table (username text)
language sql stable security definer set search_path = ''
as $$
  select p.username
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.id <> (select auth.uid())
    and u.email = p.username || '@splitmate.local';
$$;

revoke all on function public.list_splitmate_usernames() from public, anon;
grant execute on function public.list_splitmate_usernames() to authenticated;
