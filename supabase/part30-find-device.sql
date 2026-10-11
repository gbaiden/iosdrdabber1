-- PHASE 1 — part 30 (find a rig without adding it). Run after part 29.
--
-- match_device() finds the connected rig's slot and CREATES one when there is
-- none, so until now every rig that connected while Social was on landed on
-- the profile, a friend's included. The app now asks first ("is this your
-- rig?") and needs a way to look without adding: find_device() is
-- match_device() minus the insert and minus the key bookkeeping. It returns
-- the slot's id, or null for a rig that isn't on this account.
--
-- Same matching rules as match_device() in part 24, in the same order, so a
-- rig find_device() says is yours is exactly the slot match_device() would
-- return for it. Read only: nothing is written.
--
-- App side: services/socialDevices.ts findDevice(). Until this has been run
-- the app treats every rig as new and asks; "Yes" still works (it goes
-- through match_device), it just asks once on each phone.

create or replace function public.find_device(
  p_serial_key text,
  p_name_key   text,
  p_type       text
)
returns uuid language plpgsql stable security definer set search_path = public as $$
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
    if dev is not null then return dev; end if;
  end if;

  -- 2. Name match, only onto a slot that has no serial yet.
  if p_name_key is not null then
    select id into dev from devices d
     where d.user_id = uid and d.device_type = p_type
       and p_name_key = any(d.match_keys)
       and (p_serial_key is null
            or not exists (select 1 from unnest(d.match_keys) k where k like 's:%'))
     limit 1;
    if dev is not null then return dev; end if;
  end if;

  -- 3. A lone serial-less slot of this type, only when no serial was offered.
  if p_serial_key is null then
    select count(*) into n from devices
     where user_id = uid and device_type = p_type;
    if n = 1 then
      select id into dev from devices d
       where d.user_id = uid and d.device_type = p_type
         and not exists (select 1 from unnest(d.match_keys) k where k like 's:%');
      if dev is not null then return dev; end if;
    end if;
  end if;

  -- 4. Not on this account. match_device() would create a slot here.
  return null;
end $$;

revoke execute on function public.find_device(text, text, text) from public, anon;
grant  execute on function public.find_device(text, text, text) to authenticated;

-- PostgREST only sees a new function after a schema reload.
notify pgrst, 'reload schema';
