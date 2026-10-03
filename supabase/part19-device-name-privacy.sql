-- PHASE 1 — part 19 (hide device names from friends). Run after part 18.
--
-- A nickname is free text the owner typed, so it can carry anything: a name, a
-- room, a household. It only ever went to accepted friends with publishing on,
-- and the leaderboard has never included it (part 15), but "my friends" and
-- "people who know what my rigs are called" are not the same set.
--
-- Default ON. The nickname is only ever set by hand, in the Rename field under
-- Your rigs, so someone who has named a rig did it knowing the name was for
-- other people; and someone who has not named one shows as "Switch 2" either
-- way. Defaulting off would have made the Rename field look broken.

alter table public.profiles
  add column if not exists show_device_names boolean not null default true;

-- ---------------------------------------------------------------- grants
-- Column-level, same as part 7: RLS is row-level and cannot say "this column".
-- Re-granting the whole set rather than adding one, so this file is the
-- complete picture of what a signed-in user may touch on their own row.
revoke select, update on public.profiles from authenticated;

-- Everything except friend_code, which only my_friend_code() returns.
grant select (id, anon_number, display_name, show_on_global, publish_profiles,
              show_device_names, created_at)
  on public.profiles to authenticated;

-- The three privacy switches, and nothing else. display_name is still set by
-- approval alone.
grant update (show_on_global, publish_profiles, show_device_names)
  on public.profiles to authenticated;

-- ------------------------------------------------- list_friend_devices()
-- Same return type as part 14, so this replaces in place. The nickname is
-- blanked server-side rather than hidden in the client: a client-side filter
-- still ships the name over the wire, where anyone reading the network tab
-- can see it, which is not what the switch promises.
create or replace function public.list_friend_devices()
returns table (
  owner_id      uuid,
  owner_name    text,
  device_id     uuid,
  device_type   text,
  nickname      text,
  share_code    text,
  updated_at    timestamptz,
  total_cycles  int,
  total_seconds bigint
)
language sql stable security definer set search_path = public as $$
  select p.id,
         coalesce(p.display_name::text, 'Anonymous #' || p.anon_number),
         d.id,
         d.device_type,
         case when p.show_device_names then d.nickname end,
         d.share_code,
         d.profiles_updated_at,
         coalesce(s.total_cycles, 0),
         coalesce(s.total_seconds, 0)
    from friendships f
    join profiles p on p.id = f.friend_id
    join devices  d on d.user_id = p.id
    left join device_stats s on s.device_id = d.id
   where f.user_id = auth.uid()
     and f.status = 'accepted'
     and p.publish_profiles = true
     and d.share_code is not null
   order by p.anon_number, d.device_type, d.created_at;
$$;

-- Part 16's rule: never callable signed out.
revoke execute on function public.list_friend_devices() from public, anon;
grant  execute on function public.list_friend_devices() to authenticated;
