-- PHASE 1 — part 15 (per-device breakdown on the leaderboard). Run after 14.
--
-- Adds a `devices` array so a row can be expanded into what each rig did,
-- instead of only ever showing the combined total. Ranking still uses the
-- combined number.
--
-- Deliberately no nickname in here. A nickname is something the owner wrote
-- and is only meant for friends; the global board should expose the rig type
-- and its numbers, nothing else.
--
-- Return type changes, so this drops and recreates.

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
         order by (sn.captured_on <= cutoff) desc, sn.captured_on desc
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

grant execute on function public.get_leaderboard(text, text, int) to authenticated;
