-- PHASE 1 — part 26c (merged rigs: the old row is never shown). Run after 26b.

-- ---------------------------------------- 3. the old row is never shown
-- Owner's own rig list (the app reads the table directly).
drop policy if exists devices_select on public.devices;
create policy devices_select on public.devices for select
  using (user_id = auth.uid() and merged_into is null);

-- Part 3's devices_write was FOR ALL, and a FOR ALL policy also grants SELECT,
-- which would show the merged row anyway. Split into the commands it is for,
-- same rule, merged rows excluded (so they also can't be renamed or removed
-- from the app). Column grants are unchanged: the app still only updates
-- nickname/share_code/profiles_updated_at, and never inserts directly.
drop policy if exists devices_write on public.devices;
drop policy if exists devices_insert on public.devices;
drop policy if exists devices_update on public.devices;
drop policy if exists devices_delete on public.devices;
create policy devices_insert on public.devices for insert
  with check (user_id = auth.uid());
create policy devices_update on public.devices for update
  using (user_id = auth.uid() and merged_into is null)
  with check (user_id = auth.uid());
create policy devices_delete on public.devices for delete
  using (user_id = auth.uid() and merged_into is null);

-- Friends' view: same as part 21 (with profile names), minus merged rows.
-- Dropped and recreated rather than replaced, like part 21 did: Postgres won't
-- replace a function whose result columns changed along the way.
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
     and d.merged_into is null
   order by p.anon_number, d.device_type, d.created_at;
$$;

revoke execute on function public.list_friend_devices() from public, anon;
grant  execute on function public.list_friend_devices() to authenticated;

-- Leaderboard: same as part 25, minus merged rows (the live rig already
-- carries their totals, so counting them again would double them).
create or replace function public.get_leaderboard(
  p_window text default 'lifetime',
  p_scope  text default 'global',
  p_limit  int  default 100
)
returns table (
  user_id      uuid,
  name         text,
  cycles       bigint,
  seconds      bigint,
  is_me        boolean,
  device_types text[],
  devices      jsonb,
  freshness    text
)
language plpgsql security definer set search_path = public as $$
declare
  cutoff date;
begin
  if p_window not in ('lifetime','weekly','monthly') then
    raise exception 'bad window';
  end if;
  if p_scope not in ('global','friends') then
    raise exception 'bad scope';
  end if;

  cutoff := case p_window
              when 'weekly'  then current_date - 7
              when 'monthly' then current_date - 30
              else null end;

  return query
  with visible as (
    select p.id, p.anon_number, p.display_name
      from profiles p
     where p.id = auth.uid()
        or (p_scope = 'global'  and p.show_on_global = true)
        or (p_scope = 'friends' and public.is_friend(p.id))
  ),
  per_device as (
    select d.user_id,
           d.device_type,
           case when cutoff is null then coalesce(s.total_cycles, 0)
                else greatest(coalesce(s.total_cycles, 0)
                     - coalesce(base.total_cycles, coalesce(s.total_cycles, 0)), 0)
           end::bigint as cycles,
           case when cutoff is null then coalesce(s.total_seconds, 0)
                else greatest(coalesce(s.total_seconds, 0)
                     - coalesce(base.total_seconds, coalesce(s.total_seconds, 0)), 0)
           end::bigint as seconds,
           greatest(d.profiles_updated_at, s.updated_at) as last_sync
      from devices d
      join visible v on v.id = d.user_id
      left join device_stats s on s.device_id = d.id
      left join lateral (
        select sn.total_cycles, sn.total_seconds
          from stat_snapshots sn
         where sn.device_id = d.id
         order by
           (sn.captured_on <= cutoff) desc,
           case when sn.captured_on <= cutoff then sn.captured_on end desc nulls last,
           sn.captured_on asc
         limit 1
      ) base on cutoff is not null
     where d.merged_into is null
  )
  select v.id,
         coalesce(v.display_name::text, 'Anonymous #' || v.anon_number),
         coalesce(sum(pd.cycles), 0)::bigint,
         coalesce(sum(pd.seconds), 0)::bigint,
         v.id = auth.uid(),
         coalesce(
           array_agg(pd.device_type order by pd.device_type)
             filter (where pd.device_type is not null),
           '{}'::text[]
         ),
         coalesce(
           jsonb_agg(
             jsonb_build_object(
               'type', pd.device_type,
               'cycles', pd.cycles,
               'seconds', pd.seconds
             ) order by pd.device_type
           ) filter (where pd.device_type is not null),
           '[]'::jsonb
         ),
         case
           when max(pd.last_sync) >= now() - interval '7 days'  then 'fresh'
           when max(pd.last_sync) >= now() - interval '30 days' then 'aging'
           else 'stale'
         end
    from visible v
    left join per_device pd on pd.user_id = v.id
   group by v.id, v.display_name, v.anon_number
   order by 3 desc, 4 desc
   limit least(p_limit, 500);
end $$;

revoke execute on function public.get_leaderboard(text, text, int) from public, anon;
grant  execute on function public.get_leaderboard(text, text, int) to authenticated;
