-- PHASE 1 — part 5 of 6 (5-leaderboard). Run in order.

create or replace function public.get_leaderboard(
  p_window text default 'lifetime',
  p_scope  text default 'global',
  p_limit  int  default 100
)
returns table (user_id uuid, name text, cycles bigint, seconds bigint, is_me boolean)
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
           case when cutoff is null then s.total_cycles
                else greatest(s.total_cycles - coalesce(base.total_cycles, s.total_cycles), 0)
           end::bigint as cycles,
           case when cutoff is null then s.total_seconds
                else greatest(s.total_seconds - coalesce(base.total_seconds, s.total_seconds), 0)
           end::bigint as seconds
      from device_stats s
      join devices d on d.id = s.device_id
      join visible v on v.id = d.user_id
      left join lateral (
        select sn.total_cycles, sn.total_seconds
          from stat_snapshots sn
         where sn.device_id = s.device_id
         order by (sn.captured_on <= cutoff) desc, sn.captured_on desc
         limit 1
      ) base on cutoff is not null
  )
  select v.id,
         coalesce(v.display_name::text, 'Anonymous #' || v.anon_number),
         coalesce(sum(pd.cycles), 0)::bigint,
         coalesce(sum(pd.seconds), 0)::bigint,
         v.id = auth.uid()
    from visible v
    left join per_device pd on pd.user_id = v.id
   group by v.id, v.display_name, v.anon_number
   order by 3 desc, 4 desc
   limit least(p_limit, 500);
end $$;

grant execute on function
  public.request_friend(text),
  public.accept_friend(uuid),
  public.reset_device_baseline(uuid),
  public.get_leaderboard(text, text, int),
  public.is_friend(uuid)
to authenticated;

revoke all on function public.gen_friend_code() from anon, authenticated;
