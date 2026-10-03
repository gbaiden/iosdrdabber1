-- PHASE 1 — part 16 (database linter fixes). Run after part 15.
--
-- Postgres grants EXECUTE on every new function to PUBLIC by default. Granting
-- to `authenticated` never removed that, so every RPC was also callable by the
-- `anon` role — i.e. by anyone with the public anon key, which ships in the JS
-- bundle, with no sign-in at all.
--
-- Most of them are harmless to anon because they filter on auth.uid(), which is
-- null when signed out. Two are not:
--
--   get_leaderboard  — its visible CTE matches on `show_on_global = true`
--                      independently of auth.uid(), so a signed-out stranger
--                      could read the entire global board in one REST call.
--                      People opted into being seen by other users of the app,
--                      not by anyone who fetches a URL.
--
--   request_friend   — raises a distinct error for an unknown code versus a
--                      real one, so anon could brute force friend codes and
--                      tell valid from invalid. An unauthenticated oracle on
--                      the one value the whole friend system treats as secret.

-- ---------------------------------------------------- 1. search_path pinning
-- A mutable search_path lets a caller shadow a referenced object by creating
-- one in a schema earlier in the path. Every other function already pins this;
-- these two were missed.
alter function public.gen_friend_code() set search_path = public;
alter function public.guard_monotonic_stats() set search_path = public;

-- ------------------------------------------------- 2. close the anon surface
revoke execute on function
  public.gen_friend_code(),
  public.reset_device_baseline(uuid),
  public.is_friend(uuid),
  public.request_friend(text),
  public.accept_friend(uuid),
  public.get_leaderboard(text, text, int),
  public.my_friend_code(),
  public.delete_my_account(),
  public.match_device(text, text),
  public.list_friends(),
  public.unfriend(uuid),
  public.list_friend_devices()
from public, anon;

grant execute on function
  public.reset_device_baseline(uuid),
  public.is_friend(uuid),
  public.request_friend(text),
  public.accept_friend(uuid),
  public.get_leaderboard(text, text, int),
  public.my_friend_code(),
  public.delete_my_account(),
  public.match_device(text, text),
  public.list_friends(),
  public.unfriend(uuid),
  public.list_friend_devices()
to authenticated;

-- ------------------------------------------- 3. trigger functions are not API
-- These only ever run as triggers. Calling one over REST errors anyway, but
-- there is no reason for them to appear in the API surface at all.
revoke execute on function
  public.guard_monotonic_stats(),
  public.validate_name_request(),
  public.apply_approved_name()
from public, anon, authenticated;

-- Supabase's own, created by the "Enable automatic RLS" project option. It
-- fires as an event trigger regardless of who can execute it, so revoking
-- changes nothing except taking it off the public API.
do $$
begin
  execute 'revoke execute on function public.rls_auto_enable() from public, anon, authenticated';
exception when undefined_function then
  raise notice 'rls_auto_enable not present, skipping';
end $$;

-- ------------------------------------------ 4. belt and braces on the oracle
-- The revoke above already stops anon reaching this. The explicit check means
-- it stays shut even if a future grant is written carelessly, and it fails the
-- same way for an unknown code as for a signed-out caller.
create or replace function public.request_friend(p_code text)
returns table (friend_id uuid, name text)
language plpgsql security definer set search_path = public as $$
declare
  target uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;

  select id into target from profiles
   where friend_code = upper(trim(p_code));

  if target is null       then raise exception 'no such friend code'; end if;
  if target = auth.uid()  then raise exception 'that is your own code'; end if;

  if exists (select 1 from friendships
              where user_id = auth.uid() and friendships.friend_id = target) then
    raise exception 'already requested or already friends';
  end if;

  if exists (select 1 from friendships
              where user_id = target and friendships.friend_id = auth.uid()
                and status = 'pending') then
    update friendships set status = 'accepted'
      where user_id = target and friendships.friend_id = auth.uid();
    insert into friendships (user_id, friend_id, status)
      values (auth.uid(), target, 'accepted');
  else
    insert into friendships (user_id, friend_id, status)
      values (auth.uid(), target, 'pending');
  end if;

  return query
    select p.id, coalesce(p.display_name::text, 'Anonymous #' || p.anon_number)
      from profiles p where p.id = target;
end $$;

revoke execute on function public.request_friend(text) from public, anon;
grant execute on function public.request_friend(text) to authenticated;

-- Verify: this should return zero rows.
--   select p.proname
--     from pg_proc p
--     join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public'
--      and has_function_privilege('anon', p.oid, 'EXECUTE');
