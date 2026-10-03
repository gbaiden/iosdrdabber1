-- PHASE 1 — part 7 (column locks). Run after parts 1-6.
--
-- Fixes two holes: RLS is row-level, so a policy that lets you read a row lets
-- you read EVERY column of it. friend_code was readable off the leaderboard,
-- and display_name was writable directly, skipping name approval.

-- ---------------------------------------------------------------- profiles
revoke select, update on public.profiles from authenticated;

-- Everything except friend_code.
grant select (id, anon_number, display_name, show_on_global, publish_profiles, created_at)
  on public.profiles to authenticated;

-- Only the two privacy switches. display_name is set by approval, never by the user.
grant update (show_on_global, publish_profiles)
  on public.profiles to authenticated;

-- Your own code, and only your own.
create or replace function public.my_friend_code()
returns text language sql stable security definer set search_path = public as $$
  select friend_code from profiles where id = auth.uid();
$$;

-- ---------------------------------------------------------------- friendships
-- Only request_friend() and accept_friend() write this, and they run as owner,
-- so the client needs no direct write access at all.
revoke insert, update on public.friendships from authenticated;

grant execute on function public.my_friend_code() to authenticated;
