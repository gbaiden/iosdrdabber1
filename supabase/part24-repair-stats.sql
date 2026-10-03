-- PHASE 1 — part 24 (repair stats + stricter rig matching). Run after part 23.
--
-- "Fix stats" on the profile page. Sometimes a rig's counters get written into
-- the wrong slot, and the monotonic guard (part 2) then refuses to let them come
-- back down, because it cannot tell a bad high number from a real one. The only
-- ways out so far were Reset stats, which also deletes the daily history that
-- weekly and monthly are measured from, or editing the table by hand.
--
-- This overwrites the stored counters with what the connected rig itself is
-- reporting, which is the source of truth, and keeps the history:
--
--   1. The guard steps aside for this one transaction only (a transaction-local
--      setting, so nothing outlives the call).
--   2. device_stats is set to the rig's real numbers, up or down.
--   3. Snapshots are clamped DOWN to the real numbers rather than deleted. A
--      snapshot taken while the counters were inflated would sit above today's
--      real value and read as a negative week; clamped, it reads as zero for
--      those days and every honest day around it is untouched.
--
-- Refuses a half-read (zero cycles or zero seconds) for the reason part 22
-- spells out: the rig sends the two counters separately and a zero beside a
-- real number is a packet that never arrived, not a real value.

create or replace function public.guard_monotonic_stats()
returns trigger language plpgsql as $$
begin
  -- Set only by repair_device_stats(), inside its own transaction.
  if coalesce(current_setting('app.stats_repair', true), '') = 'on' then
    new.updated_at := now();
    return new;
  end if;

  if new.total_cycles  < old.total_cycles  then new.total_cycles  := old.total_cycles;  end if;
  if new.most_in_day   < old.most_in_day   then new.most_in_day   := old.most_in_day;   end if;
  if new.charge_cycles < old.charge_cycles then new.charge_cycles := old.charge_cycles; end if;
  if new.total_seconds < old.total_seconds then new.total_seconds := old.total_seconds; end if;
  new.updated_at := now();
  return new;
end $$;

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
begin
  if not exists (
    select 1 from devices where id = p_device_id and user_id = auth.uid()
  ) then
    raise exception 'not your device';
  end if;

  if coalesce(p_total_cycles, 0) <= 0 or coalesce(p_total_seconds, 0) <= 0 then
    raise exception 'rig counters not fully read yet';
  end if;

  -- true = local to this transaction.
  perform set_config('app.stats_repair', 'on', true);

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
     set total_cycles  = least(total_cycles,  p_total_cycles),
         total_seconds = least(total_seconds, p_total_seconds)
   where device_id = p_device_id
     and (total_cycles > p_total_cycles or total_seconds > p_total_seconds);

  perform set_config('app.stats_repair', 'off', true);
end $$;

-- Part 16's rule: never callable signed out.
revoke execute on function public.repair_device_stats(uuid, int, int, int, bigint, int, smallint, int)
  from public, anon;
grant  execute on function public.repair_device_stats(uuid, int, int, int, bigint, int, smallint, int)
  to authenticated;


-- ===========================================================================
-- Stop a stale name tying a new rig to an old rig's slot.
--
-- The app used to send the name (and on some paths the serial) cached from
-- whichever rig of that type was connected LAST. Step 2 below would then find
-- the old rig's slot by that name and write the NEW rig's serial onto it,
-- binding the two together for good: from then on the new rig's stats landed
-- on the old rig's slot, and the monotonic guard kept the higher of the two.
--
-- The app no longer sends anything but this connection's own values, but the
-- installed APKs still can, so the database refuses it too:
--
--   * A name may only claim a slot that has no serial yet. A slot with a
--     serial is one physical rig, and a different serial is a different rig,
--     whatever its name.
--   * The lone-slot adopt (no serial offered) gets the same rule, so a rig
--     that sends no serial can't be folded into one that does.
-- ===========================================================================

create or replace function public.match_device(
  p_serial_key text,
  p_name_key   text,
  p_type       text
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  dev uuid;
  n   int;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if p_type not in ('switch2','switchgo') then
    raise exception 'unknown device type: %', p_type;
  end if;

  -- 1. Serial match. Authoritative and not scoped by type.
  if p_serial_key is not null then
    select id into dev from devices
     where user_id = uid and p_serial_key = any(match_keys)
     limit 1;
    if dev is not null then
      perform add_match_key(dev, p_name_key);
      return dev;
    end if;
  end if;

  -- 2. Name match, ONLY onto a slot that has no serial yet (a slot from before
  --    serials existed). That is still the migration path; what it can no
  --    longer do is hand one rig's slot to another rig with the same name.
  if p_name_key is not null then
    select id into dev from devices d
     where d.user_id = uid and d.device_type = p_type
       and p_name_key = any(d.match_keys)
       and (p_serial_key is null
            or not exists (select 1 from unnest(d.match_keys) k where k like 's:%'))
     limit 1;
    if dev is not null then
      perform add_match_key(dev, p_serial_key);
      return dev;
    end if;
  end if;

  -- 3. Adopt a lone slot of this type, only when no serial was offered AND
  --    that slot has no serial of its own.
  if p_serial_key is null then
    select count(*) into n from devices
     where user_id = uid and device_type = p_type;
    if n = 1 then
      select id into dev from devices d
       where d.user_id = uid and d.device_type = p_type
         and not exists (select 1 from unnest(d.match_keys) k where k like 's:%');
      if dev is not null then
        perform add_match_key(dev, p_name_key);
        return dev;
      end if;
    end if;
  end if;

  -- 4. A rig we have not seen.
  select count(*) into n from devices where user_id = uid;
  if n >= 8 then raise exception 'device limit reached (8)'; end if;

  insert into devices (user_id, device_type, match_keys)
  values (uid, p_type, array_remove(array[p_serial_key, p_name_key], null))
  returning id into dev;

  return dev;
end $$;

revoke execute on function public.match_device(text, text, text) from public, anon;
grant  execute on function public.match_device(text, text, text) to authenticated;
