-- PHASE 1 — part 26d (merge Skrunk-tech's rigs). Run after 26c.
-- "skrunk switch old" shows as part of "skrunk switch" from then on.

-- ---------------------------------------------------- 4. merge Skrunk-tech
-- "skrunk switch old" into "skrunk switch". Safe to run more than once.
do $$
declare
  live uuid;
  old  uuid;
  off  record;
begin
  select l.id, o.id into live, old
    from devices l
    join devices o on o.user_id = l.user_id
    join profiles me on me.id = l.user_id
   where me.display_name = 'Skrunk-tech'
     and l.nickname = 'skrunk switch'     and l.device_type = 'switch2'
     and o.nickname = 'skrunk switch old' and o.device_type = 'switch2';
  if live is null then
    raise exception 'could not find both "skrunk switch" and "skrunk switch old" on Skrunk-tech';
  end if;
  update devices set merged_into = live where id = old and merged_into is distinct from live;
  select * into off from merged_offset(live);

  -- Done already if the live rig's stored totals include the old ones. (Checks
  -- the numbers, not just the link, so it still finishes the job if an earlier
  -- version of this file set the link without combining the totals.)
  if exists (select 1 from device_stats where device_id = live and total_cycles >= off.cycles) then
    raise notice 'already merged, nothing to do';
    return;
  end if;

  -- The live rig's own snapshots (taken since the split) are raw numbers;
  -- bring them up to old + new like everything else.
  update stat_snapshots
     set total_cycles  = total_cycles  + off.cycles,
         total_seconds = total_seconds + off.seconds
   where device_id = live;

  -- The live rig takes over the daily history, so weekly/monthly carry on
  -- from before the reset. (Copied; the old row keeps its own as a record.)
  insert into stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
  select live, captured_on, total_cycles, total_seconds
    from stat_snapshots where device_id = old
  on conflict (device_id, captured_on) do nothing;

  -- What the live rig has stored so far is the rig's raw (post-reset)
  -- numbers; from now on it holds old + new.
  if exists (select 1 from device_stats where device_id = live) then
    update device_stats
       set total_cycles  = total_cycles  + off.cycles,
           total_seconds = total_seconds + off.seconds
     where device_id = live;
  else
    -- Not synced since the split: start from the old totals; the next sync
    -- or Fix stats adds the rig's own on top.
    insert into device_stats (device_id, total_cycles, total_seconds)
    values (live, 0, 0);
  end if;

  raise notice 'merged: "skrunk switch" now shows old + new (old adds % cycles, % s)', off.cycles, off.seconds;
end $$;


-- ---------------------------------------------------------------- UNDO
-- Only if you ever want them apart again: take the old totals back off the
-- live rig, then unlink. (Run as one block.)
--
-- do $$
-- declare live uuid; old uuid; off record;
-- begin
--   select merged_into, id into live, old from devices where nickname = 'skrunk switch old' and merged_into is not null;
--   select * into off from merged_offset(live);
--   perform set_config('app.stats_repair', 'on', true);  -- lets the totals go down
--   update device_stats set total_cycles = greatest(total_cycles - off.cycles, 0),
--                           total_seconds = greatest(total_seconds - off.seconds, 0)
--    where device_id = live;
--   perform set_config('app.stats_repair', 'off', true);
--   delete from stat_snapshots s using stat_snapshots o
--    where s.device_id = live and o.device_id = old and s.captured_on = o.captured_on;
--   update devices set merged_into = null where id = old;
-- end $$;
