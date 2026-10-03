-- PHASE 1 — part 18 (match rigs by serial). Run after part 17.
--
-- Device names were a poor identity: rename a rig and it stops matching, and
-- two rigs of the same model with the same name are indistinguishable, so
-- "2x Switch 2" was impossible.
--
-- The serial number fixes both. It never changes, it is unique per rig, and
-- unlike the MAC it is readable on web as well as native. It comes off the
-- vendor c3 notification in the connect burst, NOT from GATT 0x2a25 — that
-- characteristic is on the Web Bluetooth blocklist and Chrome hides it from
-- getCharacteristics() entirely.
--
-- Two key shapes live in match_keys:
--   's:<hash>'  a hashed serial
--   '<hash>'    a hashed name, the old scheme, left unprefixed so that every
--               slot created before today keeps matching
--
-- Raw serials never reach the database. Only hashes, and match_keys is not
-- readable through the API by anyone (part 10).

-- Appends a key, keeping every serial key and pruning the oldest name keys
-- when the list gets long. Serials are the authoritative identity, so they
-- must never be the thing that gets dropped.
create or replace function public.add_match_key(p_device uuid, p_key text)
returns void language plpgsql security definer set search_path = public as $$
declare
  keys     text[];
  serials  text[];
  names    text[];
begin
  if p_key is null then return; end if;

  select match_keys into keys from devices where id = p_device;
  if keys is null then keys := '{}'::text[]; end if;
  if p_key = any(keys) then return; end if;

  keys := array_append(keys, p_key);

  select coalesce(array_agg(k), '{}') into serials
    from unnest(keys) k where k like 's:%';
  select coalesce(array_agg(k), '{}') into names
    from unnest(keys) k where k not like 's:%';

  if array_length(names, 1) > 3 then
    names := names[array_length(names, 1) - 2 : array_length(names, 1)];
  end if;

  update devices set match_keys = serials || names where id = p_device;
end $$;

drop function if exists public.match_device(text, text);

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

  -- 1. Serial match. Authoritative and not scoped by type: a serial already
  --    identifies one physical rig.
  if p_serial_key is not null then
    select id into dev from devices
     where user_id = uid and p_serial_key = any(match_keys)
     limit 1;
    if dev is not null then
      perform add_match_key(dev, p_name_key);
      return dev;
    end if;
  end if;

  -- 2. Name match. A hit here means a slot from before serials existed, so
  --    record the serial on it now. This is the whole migration: the first
  --    connect under the new build upgrades each existing slot in place.
  if p_name_key is not null then
    select id into dev from devices
     where user_id = uid and device_type = p_type and p_name_key = any(match_keys)
     limit 1;
    if dev is not null then
      perform add_match_key(dev, p_serial_key);
      return dev;
    end if;
  end if;

  -- 3. Adopt a lone slot of this type — but ONLY when no serial was offered.
  --    A serial that failed to match means a genuinely different rig, and
  --    adopting on that basis would silently merge two rigs into one slot and
  --    scramble both their stats.
  if p_serial_key is null then
    select count(*) into n from devices
     where user_id = uid and device_type = p_type;
    if n = 1 then
      select id into dev from devices
       where user_id = uid and device_type = p_type;
      perform add_match_key(dev, p_name_key);
      return dev;
    end if;
  end if;

  -- 4. A rig we have not seen. Raised from 5 to 8 now that duplicates of the
  --    same model are actually distinguishable.
  select count(*) into n from devices where user_id = uid;
  if n >= 8 then raise exception 'device limit reached (8)'; end if;

  insert into devices (user_id, device_type, match_keys)
  values (uid, p_type, array_remove(array[p_serial_key, p_name_key], null))
  returning id into dev;

  return dev;
end $$;

-- Same lockdown as part 16: never callable signed out, and add_match_key is
-- an internal helper rather than an API.
revoke execute on function public.add_match_key(uuid, text)
  from public, anon, authenticated;
revoke execute on function public.match_device(text, text, text) from public, anon;
grant  execute on function public.match_device(text, text, text) to authenticated;
