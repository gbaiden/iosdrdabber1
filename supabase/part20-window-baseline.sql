-- PHASE 1 — part 20 (fix weekly/monthly showing one day). Run after part 19.
--
-- Weekly and monthly are deltas: today's counter minus the counter as it stood
-- at the start of the window. The baseline came from this lateral:
--
--     order by (sn.captured_on <= cutoff) desc, sn.captured_on desc
--     limit 1
--
-- Read it for an account with a week of history and it is right: among the
-- snapshots at or before the cutoff, take the newest — the start of the
-- window. Read it for an account whose oldest snapshot is NEWER than the
-- cutoff and it falls apart. No row satisfies the first key, so every row ties
-- there, the second key takes over, and it picks the NEWEST snapshot of all,
-- which is this morning's. The delta is then "since 05:00 today" and the
-- weekly board quietly reports a single day.
--
-- Every account hits this for its first week, and every account hit it after
-- the snapshot cron was switched on, so in practice weekly has been daily this
-- whole time.
--
-- The fix: when nothing is old enough, fall back to the OLDEST snapshot rather
-- than the newest. That measures from the earliest point there is data for,
-- which is the most of the window anyone can honestly claim.
--
-- Deliberately NOT falling back to zero. Zero would read "everything this rig
-- has ever done happened this week", which is true for a genuinely new account
-- and badly false for a second-hand rig carrying its previous owner's
-- thousands of cycles — the exact thing weekly and monthly exist to sidestep.
-- Undercounting a new account's first few days is the safer direction, and it
-- corrects itself once snapshots span the full window.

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
  devices      jsonb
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
           end::bigint as seconds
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
         )
    from visible v
    left join per_device pd on pd.user_id = v.id
   group by v.id, v.display_name, v.anon_number
   order by 3 desc, 4 desc
   limit least(p_limit, 500);
end $$;

-- Part 16's rule: never callable signed out.
revoke execute on function public.get_leaderboard(text, text, int) from public, anon;
grant  execute on function public.get_leaderboard(text, text, int) to authenticated;
