-- PHASE 1 — part 29 (combine duplicate slots, safer merge). Run after part 28.
--
-- Part 28's Merge (like part 26d) ADDS one slot's totals onto another. That is
-- right only when the rig's counters were reset on the device. When two slots
-- are the same rig whose counter was never reset, both already hold the same
-- running total, so adding them doubles lifetime, and the copied history makes
-- weekly/monthly read as the whole total (a 2k rig showing 2k this week).
--
--   admin_combine_duplicates  same rig on two slots: keep the higher reading,
--                             fold the history together day by day, delete
--                             the extra slot. Nothing is added up.
--   admin_merge_rigs          now refuses a pair that looks like duplicates
--                             (the live slot already has at least half of the
--                             old slot's total, which a freshly reset rig
--                             would not).
--
-- Fixing a pair that was merged by mistake: Unmerge it, then Combine.

-- -------------------------------------------------- combine duplicates
create or replace function public.admin_combine_duplicates(p_dup uuid, p_keep uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  d   devices%rowtype;
  k   devices%rowtype;
  ds  device_stats%rowtype;
  off record;
begin
  select * into d from devices where id = p_dup  for update;
  select * into k from devices where id = p_keep for update;
  if d.id is null or k.id is null then raise exception 'rig not found'; end if;
  if d.id = k.id then raise exception 'pick two different rigs'; end if;
  if d.user_id <> k.user_id then raise exception 'both rigs must be on the same account'; end if;
  if d.device_type <> k.device_type then raise exception 'both rigs must be the same type'; end if;
  if d.merged_into is not null or k.merged_into is not null then
    raise exception 'one of them is a merged record: unmerge it first';
  end if;
  if exists (select 1 from devices where merged_into = d.id) then
    raise exception 'the slot being removed has old totals merged into it: keep that one instead';
  end if;

  -- Whatever the rig matched on, it lands on the kept slot from now on.
  update devices
     set match_keys          = array(select distinct x from unnest(k.match_keys || d.match_keys) x),
         share_code          = coalesce(k.share_code, d.share_code),
         profiles_updated_at = greatest(k.profiles_updated_at, d.profiles_updated_at)
   where id = k.id;

  -- The kept slot's stored numbers may include old totals merged into it;
  -- the duplicate's are the rig's own, so compare like with like.
  select * into off from merged_offset(k.id);

  select * into ds from device_stats where device_id = d.id;
  if ds.device_id is not null then
    -- add_merged_totals puts the offset on the incoming row, so EXCLUDED is
    -- already on the same footing as the kept row.
    insert into device_stats (device_id, total_cycles, most_in_day, charge_cycles, total_seconds,
                              fav_temp, fav_profile, fav_hold)
    values (k.id, ds.total_cycles, ds.most_in_day, ds.charge_cycles, ds.total_seconds,
            ds.fav_temp, ds.fav_profile, ds.fav_hold)
    on conflict (device_id) do update set
      total_cycles  = greatest(device_stats.total_cycles,  excluded.total_cycles),
      total_seconds = greatest(device_stats.total_seconds, excluded.total_seconds),
      most_in_day   = greatest(device_stats.most_in_day,   excluded.most_in_day),
      charge_cycles = greatest(device_stats.charge_cycles, excluded.charge_cycles),
      fav_temp      = coalesce(device_stats.fav_temp,    excluded.fav_temp),
      fav_profile   = coalesce(device_stats.fav_profile, excluded.fav_profile),
      fav_hold      = coalesce(device_stats.fav_hold,    excluded.fav_hold);
  end if;

  -- Both slots read the same running counter, so on a day both have, the
  -- higher one is the later reading.
  insert into stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
  select k.id, captured_on, total_cycles + off.cycles, total_seconds + off.seconds
    from stat_snapshots where device_id = d.id
  on conflict (device_id, captured_on) do update set
    total_cycles  = greatest(stat_snapshots.total_cycles,  excluded.total_cycles),
    total_seconds = greatest(stat_snapshots.total_seconds, excluded.total_seconds);

  insert into device_profile_names (device_id, slot, name, updated_at)
  select k.id, slot, name, updated_at from device_profile_names where device_id = d.id
  on conflict (device_id, slot) do nothing;

  delete from devices where id = d.id;
end $$;

revoke execute on function public.admin_combine_duplicates(uuid, uuid) from public, anon, authenticated;
grant  execute on function public.admin_combine_duplicates(uuid, uuid) to service_role;


-- ------------------------------------------- merge, with a duplicate check
drop function if exists public.admin_merge_rigs(uuid, uuid);

create or replace function public.admin_merge_rigs(p_old uuid, p_live uuid, p_force boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  o  devices%rowtype;
  l  devices%rowtype;
  oc bigint;
  os bigint;
  lc bigint;
  off record;
begin
  select * into o from devices where id = p_old  for update;
  select * into l from devices where id = p_live for update;
  if o.id is null or l.id is null then raise exception 'rig not found'; end if;
  if o.id = l.id then raise exception 'pick two different rigs'; end if;
  if o.user_id <> l.user_id then raise exception 'both rigs must be on the same account'; end if;
  if o.device_type <> l.device_type then raise exception 'both rigs must be the same type'; end if;
  if o.merged_into is not null then raise exception 'that rig is already merged'; end if;

  select coalesce(total_cycles, 0), coalesce(total_seconds, 0) into oc, os
    from device_stats where device_id = o.id;
  oc := coalesce(oc, 0);
  os := coalesce(os, 0);

  -- The live slot's own count, without anything already merged into it.
  select * into off from merged_offset(l.id);
  select coalesce(total_cycles, 0) - off.cycles into lc from device_stats where device_id = l.id;
  lc := coalesce(lc, 0);
  if not p_force and oc > 0 and lc * 2 >= oc then
    raise exception 'these look like the same rig on two slots, not a reset (the live slot already has % of the old slot''s % cycles). Use Combine duplicates instead, or the cycles get counted twice.', lc, oc;
  end if;

  update devices
     set match_keys = array(select distinct k from unnest(l.match_keys || o.match_keys) k)
   where id = l.id;
  update devices set match_keys = '{}', merged_into = l.id where id = o.id;

  update stat_snapshots
     set total_cycles = total_cycles + oc, total_seconds = total_seconds + os
   where device_id = l.id;

  insert into stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
  select l.id, captured_on, total_cycles, total_seconds
    from stat_snapshots where device_id = o.id
  on conflict (device_id, captured_on) do nothing;

  if exists (select 1 from device_stats where device_id = l.id) then
    update device_stats
       set total_cycles = total_cycles + oc, total_seconds = total_seconds + os
     where device_id = l.id;
  else
    insert into device_stats (device_id, total_cycles, total_seconds) values (l.id, 0, 0);
  end if;
end $$;

revoke execute on function public.admin_merge_rigs(uuid, uuid, boolean) from public, anon, authenticated;
grant  execute on function public.admin_merge_rigs(uuid, uuid, boolean) to service_role;
