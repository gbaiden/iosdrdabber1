-- PHASE 1 — part 28 (admin rig tools). Run after part 27.
--
-- The functions behind the admin panel's rig buttons. Each one is all or
-- nothing (any check failing changes nothing), and only the secret key can
-- call them: the app, signed in or out, never can.
--
--   admin_set_stats      type in a rig's real numbers, up or down
--   admin_rig_was_reset  the rig's counters were reset on the device: keep
--                        everything it did before (what admin-split-old-rig.sql
--                        plus part 26d did by hand for "skrunk switch")
--   admin_merge_rigs     fold an existing rig's totals into another (part 26d,
--                        for any pair)
--   admin_unmerge_rig    undo either of the two above
--
-- How merged rigs work is in part26-merged-rigs.sql: the old row is a hidden
-- record, and the live rig stores old + new.

-- ----------------------------------------------------------- set stats
-- Stores exactly what is typed. On a rig with merged records these are the
-- COMBINED numbers, the ones people see. With p_clamp_history, daily history
-- above the new numbers is lowered to them, like Fix stats does, so a bad
-- high reading doesn't show up as a negative week.
create or replace function public.admin_set_stats(
  p_device_id     uuid,
  p_total_cycles  int,
  p_total_seconds bigint,
  p_most_in_day   int     default null,
  p_charge_cycles int     default null,
  p_clamp_history boolean default true
)
returns void language plpgsql security definer set search_path = public as $$
declare
  off record;
begin
  if not exists (select 1 from devices where id = p_device_id and merged_into is null) then
    raise exception 'no such rig (or it is a merged record: edit the rig it is merged into)';
  end if;
  if coalesce(p_total_cycles, -1) < 0 or coalesce(p_total_seconds, -1) < 0
     or coalesce(p_most_in_day, 0) < 0 or coalesce(p_charge_cycles, 0) < 0 then
    raise exception 'numbers cannot be negative';
  end if;

  perform set_config('app.stats_repair', 'on', true);

  -- No stats row yet: insert one. add_merged_totals adds the merged records'
  -- totals to an insert, so take them off first; the update below sets the
  -- exact numbers either way.
  select * into off from merged_offset(p_device_id);
  insert into device_stats (device_id, total_cycles, total_seconds)
  values (p_device_id, greatest(p_total_cycles - off.cycles, 0), greatest(p_total_seconds - off.seconds, 0))
  on conflict (device_id) do nothing;

  update device_stats
     set total_cycles  = p_total_cycles,
         total_seconds = p_total_seconds,
         most_in_day   = coalesce(p_most_in_day, most_in_day),
         charge_cycles = coalesce(p_charge_cycles, charge_cycles)
   where device_id = p_device_id;

  if p_clamp_history then
    update stat_snapshots
       set total_cycles  = least(total_cycles,  p_total_cycles),
           total_seconds = least(total_seconds, p_total_seconds)
     where device_id = p_device_id
       and (total_cycles > p_total_cycles or total_seconds > p_total_seconds);
  end if;

  perform set_config('app.stats_repair', 'off', true);
end $$;


-- ----------------------------------------------------- rig was reset
-- Use BEFORE anyone presses Fix stats on the reset rig: Fix stats would
-- overwrite the stored totals with the small post-reset numbers and lower the
-- history to match, and then there is nothing left to keep.
--
-- The stored totals are still the pre-reset ones (the monotonic guard refused
-- the drop). They move to a new hidden record merged into this rig, so the
-- stored numbers don't change at all: from the next sync on, the rig's fresh
-- counters are added on top of them. The daily history stays where it is, and
-- the record gets a copy so an unmerge can put it back.
create or replace function public.admin_rig_was_reset(p_device_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  live   devices%rowtype;
  st     device_stats%rowtype;
  off    record;
  old_id uuid;
  nm     text;
  n      int;
begin
  select * into live from devices where id = p_device_id for update;
  if live.id is null then raise exception 'no such rig'; end if;
  if live.merged_into is not null then
    raise exception 'that rig is a merged record, not a live rig';
  end if;

  select * into st from device_stats where device_id = live.id;
  if st.device_id is null or coalesce(st.total_cycles, 0) <= 0 then
    raise exception 'that rig has no stored totals to keep';
  end if;

  if (select count(*) from devices where user_id = live.user_id) >= 8 then
    raise exception 'device limit reached (8), remove a rig first';
  end if;

  -- What this rig has done since any earlier reset: earlier records already
  -- hold everything before that.
  select * into off from merged_offset(live.id);
  if st.total_cycles - off.cycles <= 0 then
    raise exception 'nothing to keep: all of its stored totals already come from rigs merged into it';
  end if;

  nm := coalesce(live.nickname, case live.device_type when 'switch2' then 'Switch 2' else 'Switch Go' end)
        || ' old ' || to_char(current_date, 'YYYY-MM-DD');
  select count(*) into n from devices where user_id = live.user_id and nickname like nm || '%';
  if n > 0 then nm := nm || ' (' || (n + 1) || ')'; end if;

  insert into devices (user_id, device_type, match_keys, nickname, share_code,
                       profiles_updated_at, created_at, merged_into)
  values (live.user_id, live.device_type, '{}', nm,
          live.share_code, live.profiles_updated_at, live.created_at, live.id)
  returning id into old_id;

  -- device_stats inserts get the merged totals added on the way in, and old_id
  -- has nothing merged into it, so this lands as written.
  insert into device_stats (device_id, total_cycles, most_in_day, charge_cycles, total_seconds,
                            fav_temp, fav_profile, fav_hold, updated_at)
  values (old_id,
          greatest(st.total_cycles - off.cycles, 0), st.most_in_day, st.charge_cycles,
          greatest(st.total_seconds - off.seconds, 0),
          st.fav_temp, st.fav_profile, st.fav_hold, st.updated_at);

  -- The record's own history, for an unmerge. Its stats insert above already
  -- wrote today's row, which this then leaves alone.
  insert into stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
  select old_id, captured_on,
         greatest(total_cycles - off.cycles, 0), greatest(total_seconds - off.seconds, 0)
    from stat_snapshots where device_id = live.id
  on conflict (device_id, captured_on) do nothing;

  insert into device_profile_names (device_id, slot, name, updated_at)
  select old_id, slot, name, updated_at
    from device_profile_names where device_id = live.id;

  return old_id;
end $$;


-- ------------------------------------------------------------- merge
-- p_old's totals are added to p_live, and p_old becomes a hidden record of
-- them. For two slots of one physical rig where the second started after a
-- reset. NOT for two slots that are the same rig without a reset (the counters
-- would be counted twice): delete the duplicate instead.
create or replace function public.admin_merge_rigs(p_old uuid, p_live uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  o  devices%rowtype;
  l  devices%rowtype;
  oc bigint;
  os bigint;
begin
  select * into o from devices where id = p_old  for update;
  select * into l from devices where id = p_live for update;
  if o.id is null or l.id is null then raise exception 'rig not found'; end if;
  if o.id = l.id then raise exception 'pick two different rigs'; end if;
  if o.user_id <> l.user_id then raise exception 'both rigs must be on the same account'; end if;
  if o.device_type <> l.device_type then raise exception 'both rigs must be the same type'; end if;
  if o.merged_into is not null then raise exception 'that rig is already merged'; end if;
  -- chains and the rest are refused by part 26a's trigger

  select coalesce(total_cycles, 0), coalesce(total_seconds, 0) into oc, os
    from device_stats where device_id = o.id;
  oc := coalesce(oc, 0);
  os := coalesce(os, 0);

  -- Whatever physical rig matched the old slot now lands on the live one.
  update devices
     set match_keys = array(select distinct k from unnest(l.match_keys || o.match_keys) k)
   where id = l.id;
  update devices set match_keys = '{}', merged_into = l.id where id = o.id;

  -- Live history so far is its own raw numbers: bring it up to old + new.
  update stat_snapshots
     set total_cycles = total_cycles + oc, total_seconds = total_seconds + os
   where device_id = l.id;

  -- The old history carries on underneath, so weekly/monthly don't jump.
  insert into stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
  select l.id, captured_on, total_cycles, total_seconds
    from stat_snapshots where device_id = o.id
  on conflict (device_id, captured_on) do nothing;

  if exists (select 1 from device_stats where device_id = l.id) then
    update device_stats
       set total_cycles = total_cycles + oc, total_seconds = total_seconds + os
     where device_id = l.id;
  else
    -- add_merged_totals adds the old totals to this
    insert into device_stats (device_id, total_cycles, total_seconds) values (l.id, 0, 0);
  end if;
end $$;


-- ----------------------------------------------------------- unmerge
-- Takes the record's totals back off the live rig, gives the live rig back
-- the history from before (by dropping the days the record has its own copy
-- of), and lets the record show again as its own rig. Its match keys went to
-- the live rig and stay there, so nothing syncs to it.
create or replace function public.admin_unmerge_rig(p_old uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  o  devices%rowtype;
  oc bigint;
  os bigint;
begin
  select * into o from devices where id = p_old for update;
  if o.id is null then raise exception 'rig not found'; end if;
  if o.merged_into is null then raise exception 'that rig is not merged into anything'; end if;

  select coalesce(total_cycles, 0), coalesce(total_seconds, 0) into oc, os
    from device_stats where device_id = o.id;
  oc := coalesce(oc, 0);
  os := coalesce(os, 0);

  perform set_config('app.stats_repair', 'on', true);

  update device_stats
     set total_cycles  = greatest(total_cycles  - oc, 0),
         total_seconds = greatest(total_seconds - os, 0)
   where device_id = o.merged_into;

  delete from stat_snapshots l
   using stat_snapshots r
   where l.device_id = o.merged_into and r.device_id = o.id
     and l.captured_on = r.captured_on;

  update stat_snapshots
     set total_cycles  = greatest(total_cycles  - oc, 0),
         total_seconds = greatest(total_seconds - os, 0)
   where device_id = o.merged_into;

  update devices set merged_into = null where id = o.id;

  perform set_config('app.stats_repair', 'off', true);
end $$;


-- --------------------------------------------- secret key only
revoke execute on function public.admin_set_stats(uuid, int, bigint, int, int, boolean) from public, anon, authenticated;
revoke execute on function public.admin_rig_was_reset(uuid)    from public, anon, authenticated;
revoke execute on function public.admin_merge_rigs(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.admin_unmerge_rig(uuid)      from public, anon, authenticated;
grant  execute on function public.admin_set_stats(uuid, int, bigint, int, int, boolean) to service_role;
grant  execute on function public.admin_rig_was_reset(uuid)    to service_role;
grant  execute on function public.admin_merge_rigs(uuid, uuid) to service_role;
grant  execute on function public.admin_unmerge_rig(uuid)      to service_role;
