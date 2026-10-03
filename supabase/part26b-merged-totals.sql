-- PHASE 1 — part 26b (merged rigs: old totals added on the way in). Run after 26a.

-- --------------------------------------- 2. old totals added on the way in
-- The totals of every row merged into this rig.
create or replace function public.merged_offset(p_device_id uuid, out cycles bigint, out seconds bigint)
language sql stable set search_path = public as $$
  select coalesce(sum(s.total_cycles), 0), coalesce(sum(s.total_seconds), 0)
    from devices c join device_stats s on s.device_id = c.id
   where c.merged_into = p_device_id;
$$;
revoke execute on function public.merged_offset(uuid) from public, anon, authenticated;

-- BEFORE INSERT only. An upsert that hits an existing row still runs this
-- first and carries the result into its update, so the offset goes in exactly
-- once whichever way the upsert lands.
create or replace function public.add_merged_totals()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  off record;
begin
  select * into off from merged_offset(new.device_id);
  if off.cycles > 0 or off.seconds > 0 then
    new.total_cycles  := new.total_cycles  + off.cycles;
    new.total_seconds := new.total_seconds + off.seconds;
  end if;
  return new;
end $$;

drop trigger if exists trg_add_merged_totals on public.device_stats;
create trigger trg_add_merged_totals
  before insert on public.device_stats
  for each row execute function public.add_merged_totals();

revoke execute on function public.add_merged_totals() from public, anon, authenticated;

-- Fix stats: same as part 24, except the history clamp compares against the
-- combined numbers. Clamping against the rig's raw (post-reset) counters would
-- flatten the old history to nothing.
create or replace function public.repair_device_stats(
  p_device_id     uuid,
  p_total_cycles  int,
  p_most_in_day   int,
  p_charge_cycles int,
  p_total_seconds bigint,
  p_fav_temp      int default null,
  p_fav_profile   smallint default null,
  p_fav_hold      int default null
)
returns void language plpgsql security definer set search_path = public as $$
declare
  off record;
begin
  if not exists (
    select 1 from devices where id = p_device_id and user_id = auth.uid()
  ) then
    raise exception 'not your device';
  end if;

  if coalesce(p_total_cycles, 0) <= 0 or coalesce(p_total_seconds, 0) <= 0 then
    raise exception 'rig counters not fully read yet';
  end if;

  select * into off from merged_offset(p_device_id);

  perform set_config('app.stats_repair', 'on', true);

  -- The raw counters go in; add_merged_totals adds the old rig's on the way.
  insert into device_stats (device_id, total_cycles, most_in_day, charge_cycles,
                            total_seconds, fav_temp, fav_profile, fav_hold)
  values (p_device_id, p_total_cycles, coalesce(p_most_in_day, 0),
          coalesce(p_charge_cycles, 0), p_total_seconds,
          p_fav_temp, p_fav_profile, p_fav_hold)
  on conflict (device_id) do update set
    total_cycles  = excluded.total_cycles,
    most_in_day   = excluded.most_in_day,
    charge_cycles = excluded.charge_cycles,
    total_seconds = excluded.total_seconds,
    fav_temp      = excluded.fav_temp,
    fav_profile   = excluded.fav_profile,
    fav_hold      = excluded.fav_hold;

  update stat_snapshots
     set total_cycles  = least(total_cycles,  p_total_cycles  + off.cycles),
         total_seconds = least(total_seconds, p_total_seconds + off.seconds)
   where device_id = p_device_id
     and (total_cycles > p_total_cycles + off.cycles or total_seconds > p_total_seconds + off.seconds);

  perform set_config('app.stats_repair', 'off', true);
end $$;

revoke execute on function public.repair_device_stats(uuid, int, int, int, bigint, int, smallint, int)
  from public, anon;
grant  execute on function public.repair_device_stats(uuid, int, int, int, bigint, int, smallint, int)
  to authenticated;
