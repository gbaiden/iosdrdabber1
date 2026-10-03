-- PHASE 1 — part 25 (leaderboard staleness dot). Run after part 24.
--
-- Adds one column to get_leaderboard: how recently that person's numbers were
-- last synced, as a bucket, for the coloured dot beside their totals.
--
--   fresh  synced in the last 7 days        green
--   aging  synced 7 to 30 days ago          orange
--   stale  30+ days ago, or never synced    red
--
-- A bucket, not a timestamp, on purpose. The board is readable by everyone on
-- it, and an exact last-sync time would be a running record of when each
-- person last used their rig. Three coarse buckets say "these numbers may be
-- old" without saying anything more.
--
-- Last sync is the newest of devices.profiles_updated_at and
-- device_stats.updated_at across all of their rigs.
--
-- The return type changes, so the function is dropped and recreated rather than
-- replaced; Postgres refuses to change a function's result columns in place.
-- The app reads the new column if it is there and shows no dot if it isn't, so
-- this can run before or after the app update.

drop function if exists public.get_leaderboard(text, text, int);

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
  -- Starts from devices, not device_stats, so a rig that has connected but
  -- never synced still shows in the breakdown at zero rather than vanishing.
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
           -- Either write counts as a sync: stats and profiles go up together,
           -- but the stats row only changes when the numbers do.
           greatest(d.profiles_updated_at, s.updated_at) as last_sync
      from devices d
      join visible v on v.id = d.user_id
      left join device_stats s on s.device_id = d.id
      left join lateral (
        select sn.total_cycles, sn.total_seconds
          from stat_snapshots sn
         where sn.device_id = d.id
         order by
           -- 1. Prefer a snapshot at or before the cutoff: a real window start.
           (sn.captured_on <= cutoff) desc,
           -- 2. Among those, the newest — the one closest to the cutoff.
           --    NULL for everything in the other group, hence NULLS LAST.
           case when sn.captured_on <= cutoff then sn.captured_on end desc nulls last,
           -- 3. Only reached when nothing is old enough, and every row above
           --    tied. Oldest first, so a young account measures from its
           --    earliest day instead of from this morning.
           sn.captured_on asc
         limit 1
      ) base on cutoff is not null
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

-- Part 16's rule: never callable signed out.
revoke execute on function public.get_leaderboard(text, text, int) from public, anon;
grant  execute on function public.get_leaderboard(text, text, int) to authenticated;
