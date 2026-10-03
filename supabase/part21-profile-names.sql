-- PHASE 1 — part 21 (profile names, and devices readable by owner only).
-- Run after part 20.
--
-- Two things in one file, because the second is what makes the first private.
--
--   1. A name for each of a rig's five heat profiles, kept on the account so it
--      follows the rig to any phone signed in to it, and shown to friends in
--      place of "Profile 3". Friends only see names with the new
--      show_profile_names switch on (default on, same reasoning as part 19).
--
--   2. devices and device_stats become readable by their owner only. Part 3's
--      policy let any signed-in user read every devices row belonging to
--      someone on the global board with publishing on, and every row of a
--      friend. The column grants include nickname and share_code, so:
--        - a stranger could read anyone's rig names and all five profiles,
--          given a user_id, and the leaderboard hands those out;
--        - a friend could read a nickname straight off the table, skipping the
--          show_device_names switch that list_friend_devices() honours.
--      Verified against a replay of parts 1-20. Nothing in the app reads
--      another user's devices or device_stats directly: the leaderboard and
--      the friend viewer both go through security definer RPCs, which these
--      policies do not apply to. So owner-only costs nothing.

-- ------------------------------------------------ 1. devices: owner only
drop policy if exists devices_select on public.devices;
create policy devices_select on public.devices for select
  using (user_id = auth.uid());

drop policy if exists device_stats_select on public.device_stats;
create policy device_stats_select on public.device_stats for select
  using (exists (
    select 1 from devices d
     where d.id = device_stats.device_id and d.user_id = auth.uid()
  ));

-- --------------------------------------------------- 2. the names table
-- Its own table rather than a text[] on devices. One row per named slot means
-- two phones renaming different profiles at once can't overwrite each other,
-- which a single array column would need a read-modify-write to avoid. And it
-- cascades off devices, so removing a rig takes its names with it.
--
-- No row means no name. Clearing a name deletes the row rather than storing
-- an empty string, so there is exactly one way to be unnamed.
create table if not exists public.device_profile_names (
  device_id  uuid        not null references public.devices(id) on delete cascade,
  slot       smallint    not null check (slot between 1 and 5),
  name       text        not null check (
               char_length(name) between 1 and 20
               and name = btrim(name)
               and name !~ '[\x01-\x1f\x7f-\u009f\u202a-\u202e\u2066-\u2069]'
             ),
  updated_at timestamptz not null default now(),
  primary key (device_id, slot)
);

alter table public.device_profile_names enable row level security;

drop policy if exists device_profile_names_select on public.device_profile_names;
create policy device_profile_names_select on public.device_profile_names for select
  using (exists (
    select 1 from devices d
     where d.id = device_profile_names.device_id and d.user_id = auth.uid()
  ));

-- Supabase grants every new table to anon and authenticated by default. Take
-- all of that back: the owner may read, and every write goes through
-- set_profile_name(), which cleans the text up first.
revoke all on public.device_profile_names from public, anon, authenticated;
grant select on public.device_profile_names to authenticated;

-- ---------------------------------------------------- set_profile_name()
-- Sets or clears one slot's name. Returns what was stored, or null when the
-- name was cleared. The app cleans names the same way before sending, so this
-- only changes anything for a caller that skipped the app.
create or replace function public.set_profile_name(
  p_device uuid,
  p_slot   int,
  p_name   text
)
returns text language plpgsql security definer set search_path = public as $$
declare
  n text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if p_slot is null or p_slot not between 1 and 5 then
    raise exception 'profile must be 1 to 5';
  end if;
  if not exists (
    select 1 from devices where id = p_device and user_id = auth.uid()
  ) then
    raise exception 'not your device';
  end if;

  -- Control characters and bidi overrides out. Tab, newline and the other
  -- whitespace controls (0x09-0x0d) are left for the next step, so they become
  -- a space rather than gluing two words together. Then runs of whitespace go
  -- down to one space and the ends are trimmed. src/profileNames.ts does the
  -- same before sending, so the field already shows what will be stored.
  n := regexp_replace(coalesce(p_name, ''),
         '[\x01-\x08\x0e-\x1f\x7f-\u009f\u202a-\u202e\u2066-\u2069]', '', 'g');
  n := btrim(regexp_replace(n, '\s+', ' ', 'g'));

  if n = '' then
    delete from device_profile_names where device_id = p_device and slot = p_slot;
    return null;
  end if;

  if char_length(n) > 20 then
    raise exception 'Profile names are up to 20 characters.';
  end if;

  insert into device_profile_names (device_id, slot, name)
  values (p_device, p_slot, n)
  on conflict (device_id, slot)
  do update set name = excluded.name, updated_at = now();

  return n;
end $$;

-- Part 16's rule: never callable signed out.
revoke execute on function public.set_profile_name(uuid, int, text) from public, anon;
grant  execute on function public.set_profile_name(uuid, int, text) to authenticated;

-- ------------------------------------------------- 3. the privacy switch
alter table public.profiles
  add column if not exists show_profile_names boolean not null default true;

-- The whole set again, as in part 19, so this file is the complete picture of
-- what a signed-in user may touch on their own profiles row.
revoke select, update on public.profiles from authenticated;

grant select (id, anon_number, display_name, show_on_global, publish_profiles,
              show_device_names, show_profile_names, created_at)
  on public.profiles to authenticated;

grant update (show_on_global, publish_profiles, show_device_names,
              show_profile_names)
  on public.profiles to authenticated;

-- ------------------------------------------ 4. list_friend_devices(), again
-- Adds profile_names: five entries, profile 1 first, null where a slot has no
-- name. The whole column is null when the owner has the switch off or has
-- named nothing. Blanked here rather than in the client for the same reason
-- as nicknames in part 19: a client-side filter still ships the names.
--
-- The return type changes, so this drops and recreates, and the grants have
-- to be made again.
drop function if exists public.list_friend_devices();

create function public.list_friend_devices()
returns table (
  owner_id      uuid,
  owner_name    text,
  device_id     uuid,
  device_type   text,
  nickname      text,
  share_code    text,
  updated_at    timestamptz,
  total_cycles  int,
  total_seconds bigint,
  profile_names text[]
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
         coalesce(s.total_seconds, 0),
         case when p.show_profile_names then pn.names end
    from friendships f
    join profiles p on p.id = f.friend_id
    join devices  d on d.user_id = p.id
    left join device_stats s on s.device_id = d.id
    left join lateral (
      select array_agg(n.name order by g.slot) as names
        from generate_series(1, 5) as g(slot)
        left join device_profile_names n
          on n.device_id = d.id and n.slot = g.slot
      having count(n.name) > 0
    ) pn on true
   where f.user_id = auth.uid()
     and f.status = 'accepted'
     and p.publish_profiles = true
     and d.share_code is not null
   order by p.anon_number, d.device_type, d.created_at;
$$;

revoke execute on function public.list_friend_devices() from public, anon;
grant  execute on function public.list_friend_devices() to authenticated;

-- Verify: both of these should return zero rows. The first skips functions
-- that belong to an extension (citext brings dozens), which are not ours.
--   select p.proname
--     from pg_proc p
--     join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public'
--      and has_function_privilege('anon', p.oid, 'EXECUTE')
--      and not exists (select 1 from pg_depend d
--                       where d.objid = p.oid and d.deptype = 'e');
--
--   select privilege_type
--     from information_schema.role_table_grants
--    where table_name = 'device_profile_names'
--      and grantee in ('anon', 'PUBLIC');
