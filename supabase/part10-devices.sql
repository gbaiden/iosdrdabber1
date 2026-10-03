-- PHASE 1 — part 10 (device slots). Run after part 9.

-- Column locks. match_keys holds fingerprints of the rig's name, and device
-- names are low entropy ("Aiden's Switch"), so anyone who can read a hash can
-- guess their way back to the name. Nobody reads this column through the API,
-- not even its owner. Matching happens server-side in match_device() below,
-- so the fingerprints never leave the database.
revoke select, insert, update on public.devices from authenticated;

grant select (id, user_id, device_type, nickname, share_code,
              profiles_updated_at, created_at)
  on public.devices to authenticated;

grant update (nickname, share_code, profiles_updated_at)
  on public.devices to authenticated;

-- delete stays granted: removing a rig you sold is normal.
-- insert stays revoked: slots are only ever created by match_device().

create or replace function public.match_device(p_key text, p_type text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  dev  uuid;
  n    int;
  keys text[];
begin
  if uid is null then raise exception 'not signed in'; end if;
  if p_type not in ('switch2','switchgo') then
    raise exception 'unknown device type: %', p_type;
  end if;

  -- 1. a fingerprint we have seen before
  if p_key is not null then
    select id into dev from devices
     where user_id = uid and device_type = p_type and p_key = any(match_keys)
     limit 1;
    if dev is not null then return dev; end if;
  end if;

  -- 2. exactly one slot of this type, so it must be this rig. Append the
  --    fingerprint rather than replacing: two phones can normalise the same
  --    name slightly differently, and overwriting would leave them fighting
  --    over one field on every connect. Also covers a rename.
  select count(*) into n from devices
   where user_id = uid and device_type = p_type;

  if n = 1 then
    select id, match_keys into dev, keys from devices
     where user_id = uid and device_type = p_type;

    if p_key is not null and not (p_key = any(keys)) then
      keys := array_append(keys, p_key);
      if array_length(keys, 1) > 5 then
        keys := keys[array_length(keys, 1) - 4 : array_length(keys, 1)];
      end if;
      update devices set match_keys = keys where id = dev;
    end if;

    return dev;
  end if;

  -- 3. nothing matched, so it is a rig we have not seen. The monotonic stat
  --    guard is the backstop if this guesses wrong.
  select count(*) into n from devices where user_id = uid;
  if n >= 5 then raise exception 'device limit reached (5)'; end if;

  insert into devices (user_id, device_type, match_keys)
  values (uid, p_type,
          case when p_key is null then '{}'::text[] else array[p_key] end)
  returning id into dev;

  return dev;
end $$;

grant execute on function public.match_device(text, text) to authenticated;
