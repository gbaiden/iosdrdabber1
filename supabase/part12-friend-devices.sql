-- PHASE 1 — part 12 (friend device profiles). Run after part 11.
--
-- One call for the whole "see a friend's profiles" screen. Doing this from the
-- client would mean fetching friend ids, then querying devices with an IN
-- clause, and hoping the policies line up. Here the filtering is explicit:
-- accepted friends only, publishing switched on, and a share code actually
-- present.
--
-- share_code stays opaque. The server has no idea what is inside it.

create or replace function public.list_friend_devices()
returns table (
  owner_id    uuid,
  owner_name  text,
  device_id   uuid,
  device_type text,
  nickname    text,
  share_code  text,
  updated_at  timestamptz
)
language sql stable security definer set search_path = public as $$
  select p.id,
         coalesce(p.display_name::text, 'Anonymous #' || p.anon_number),
         d.id,
         d.device_type,
         d.nickname,
         d.share_code,
         d.profiles_updated_at
    from friendships f
    join profiles p on p.id = f.friend_id
    join devices  d on d.user_id = p.id
   where f.user_id = auth.uid()
     and f.status = 'accepted'
     and p.publish_profiles = true
     and d.share_code is not null
   order by p.anon_number, d.created_at;
$$;

grant execute on function public.list_friend_devices() to authenticated;
