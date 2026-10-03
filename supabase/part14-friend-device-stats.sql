-- PHASE 1 — part 14 (per-rig stats in the friend viewer). Run after part 13.
--
-- The leaderboard sums a person's rigs into one number, which is right for
-- ranking but hides the breakdown. When someone owns both a Switch 2 and a Go,
-- you should be able to see what each one has actually done.
--
-- Return type changes, so this drops and recreates.

drop function if exists public.list_friend_devices();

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
         d.nickname,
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

grant execute on function public.list_friend_devices() to authenticated;
