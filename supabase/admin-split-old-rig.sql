-- ONE-OFF: split a rig whose counters were reset into two slots.
--
-- "skrunk switch" (Switch 2) was reset on the rig itself. The database still
-- holds its old totals (the monotonic guard refused to drop them), so:
--
--   * a NEW slot, "skrunk switch old", gets those old totals, their daily
--     history (so weekly/monthly still count what was done before the reset),
--     the profiles and the profile names;
--   * the real slot, "skrunk switch", keeps its match keys (serial), so the
--     rig keeps syncing to it, and its stats are cleared so it starts fresh
--     from what the rig reports now.
--
-- The old slot gets NO match keys, so no rig can ever be matched onto it: with
-- two Switch 2 slots, match_device only matches by serial or by a stored name
-- key, and it has neither. It shows on the profile and leaderboard as a
-- second Switch 2, and lifetime totals are old + new.
--
-- Run step 1 first and check it lists exactly your rig. Then run step 2.
-- Afterwards, with the rig connected, press "Fix stats" on "skrunk switch" in
-- the app so its fresh numbers go up straight away.


-- STEP 1: preview. Should be one row: your Switch 2 with the old totals.
select d.id, d.nickname, d.device_type, d.created_at,
       s.total_cycles, s.total_seconds, s.charge_cycles,
       coalesce(p.display_name::text, 'Anonymous #' || p.anon_number) as account,
       (select count(*) from stat_snapshots sn where sn.device_id = d.id) as snapshots
  from devices d
  join profiles p on p.id = d.user_id
  left join device_stats s on s.device_id = d.id
 where d.nickname = 'skrunk switch' and d.device_type = 'switch2';


-- STEP 2: the split. All or nothing: any check failing changes nothing.
do $$
declare
  cur    devices%rowtype;
  old_id uuid;
  n      int;
begin
  select count(*) into n from devices
   where nickname = 'skrunk switch' and device_type = 'switch2';
  if n <> 1 then
    raise exception 'expected exactly one Switch 2 named "skrunk switch", found %', n;
  end if;

  select * into cur from devices
   where nickname = 'skrunk switch' and device_type = 'switch2';

  if not exists (select 1 from device_stats where device_id = cur.id and total_cycles > 1) then
    raise exception 'that slot has no old totals to move (already split, or fixed to the reset numbers?)';
  end if;
  if exists (select 1 from devices where user_id = cur.user_id and nickname = 'skrunk switch old') then
    raise exception 'there is already a "skrunk switch old" on this account';
  end if;
  if (select count(*) from devices where user_id = cur.user_id) >= 8 then
    raise exception 'device limit reached (8)';
  end if;

  -- 1. The old rig. Empty match_keys: nothing can ever be matched onto it.
  insert into devices (user_id, device_type, match_keys, nickname, share_code, profiles_updated_at, created_at)
  values (cur.user_id, 'switch2', '{}', 'skrunk switch old', cur.share_code, cur.profiles_updated_at, cur.created_at)
  returning id into old_id;

  -- 2. Daily history moves with the old totals. Done BEFORE the stats insert,
  --    whose trigger writes today's snapshot for the new slot.
  update stat_snapshots set device_id = old_id where device_id = cur.id;

  -- 3. The old totals.
  insert into device_stats (device_id, total_cycles, most_in_day, charge_cycles, total_seconds,
                            fav_temp, fav_profile, fav_hold, updated_at)
  select old_id, total_cycles, most_in_day, charge_cycles, total_seconds,
         fav_temp, fav_profile, fav_hold, updated_at
    from device_stats where device_id = cur.id;

  -- 4. Profile names, so the old rig's shared profiles keep their names.
  insert into device_profile_names (device_id, slot, name, updated_at)
  select old_id, slot, name, updated_at
    from device_profile_names where device_id = cur.id;

  -- 5. The real rig starts clean. Its first sync (or Fix stats) fills it in,
  --    and that first sync also writes its first daily snapshot.
  delete from device_stats where device_id = cur.id;

  raise notice 'created "skrunk switch old" (%); "skrunk switch" (%) now starts fresh', old_id, cur.id;
end $$;


-- STEP 3 (optional): check the result.
select d.nickname, d.device_type, cardinality(d.match_keys) as match_keys,
       s.total_cycles, s.total_seconds,
       (select count(*) from stat_snapshots sn where sn.device_id = d.id) as snapshots
  from devices d
  left join device_stats s on s.device_id = d.id
 where d.user_id = (select user_id from devices where nickname = 'skrunk switch' and device_type = 'switch2')
 order by d.created_at, d.nickname;
