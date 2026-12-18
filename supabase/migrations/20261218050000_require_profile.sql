-- A profile is the application's access grant. Never backfill missing rows:
-- an administrator may have removed them intentionally.
revoke insert, update, delete on public.profiles from public, anon, authenticated;
drop policy if exists "Users can create their own profile" on public.profiles;
drop policy if exists "Users can update their own profile" on public.profiles;

create schema if not exists splitmate_private;
revoke all on schema splitmate_private from public, anon, authenticated;

create or replace function splitmate_private.create_profile()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.email ~ '^[a-z0-9._-]{3,}@splitmate[.]local$' then
    insert into public.profiles (id, username)
    values (new.id, split_part(new.email, '@', 1));
  end if;
  return new;
end;
$$;
revoke all on function splitmate_private.create_profile() from public, anon, authenticated;

drop trigger if exists splitmate_create_profile on auth.users;
create trigger splitmate_create_profile after insert on auth.users
  for each row execute function splitmate_private.create_profile();

-- Restrictive policies also apply to the existing owner and member policies.
drop policy if exists "SplitMate requires a profile" on public.bill_groups;
create policy "SplitMate requires a profile" on public.bill_groups
  as restrictive for all to authenticated
  using (exists (select 1 from public.profiles where id = (select auth.uid())))
  with check (exists (select 1 from public.profiles where id = (select auth.uid())));

-- These SECURITY DEFINER routines bypass table RLS. Keep the implementations
-- private and expose only entry points that check the caller's current profile.
do $$
begin
  if to_regprocedure('splitmate_private.write_group_bill(uuid,jsonb,text,jsonb)') is null then
    alter function public.write_group_bill(uuid,jsonb,text,jsonb) set schema splitmate_private;
    alter function public.list_splitmate_usernames() set schema splitmate_private;
    alter function public.find_splitmate_account(text) set schema splitmate_private;
  end if;
end;
$$;
revoke execute on all functions in schema splitmate_private from public, anon, authenticated;

create or replace function public.write_group_bill(
  group_id uuid, bill jsonb, expected_currency text, original_bill jsonb
) returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'This account has no active profile.' using errcode = '42501';
  end if;
  return splitmate_private.write_group_bill(group_id, bill, expected_currency, original_bill);
end;
$$;

create or replace function public.add_group_bill(
  group_id uuid, bill jsonb, expected_currency text
) returns jsonb language sql security invoker set search_path = ''
as $$
  select public.write_group_bill(group_id, bill, expected_currency, null);
$$;

create or replace function public.list_splitmate_usernames()
returns table (username text) language sql stable security definer set search_path = ''
as $$
  select * from splitmate_private.list_splitmate_usernames()
  where exists (select 1 from public.profiles where id = auth.uid());
$$;

create or replace function public.find_splitmate_account(handle text)
returns table (id uuid, username text) language sql stable security definer set search_path = ''
as $$
  select * from splitmate_private.find_splitmate_account(handle)
  where exists (select 1 from public.profiles where id = auth.uid());
$$;

revoke all on function public.write_group_bill(uuid,jsonb,text,jsonb),
  public.add_group_bill(uuid,jsonb,text), public.list_splitmate_usernames(),
  public.find_splitmate_account(text) from public, anon;
grant execute on function public.write_group_bill(uuid,jsonb,text,jsonb),
  public.add_group_bill(uuid,jsonb,text), public.list_splitmate_usernames(),
  public.find_splitmate_account(text) to authenticated;

-- Enable this function under Authentication > Hooks > Custom Access Token.
-- Leave other apps' email domains alone if this Supabase project is shared.
create or replace function public.splitmate_access_token_hook(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
begin
  if event->'claims'->>'email' like '%@splitmate.local'
     and not exists (select 1 from public.profiles where id = (event->>'user_id')::uuid) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403, 'message', 'This SplitMate account is disabled.'));
  end if;
  return jsonb_build_object('claims', event->'claims');
end;
$$;

revoke all on function public.splitmate_access_token_hook(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.splitmate_access_token_hook(jsonb) to supabase_auth_admin;
grant select (id) on public.profiles to supabase_auth_admin;
drop policy if exists "Auth hook reads profile IDs" on public.profiles;
create policy "Auth hook reads profile IDs" on public.profiles
  for select to supabase_auth_admin using (true);
