-- PHASE 3 — part 41 (one time Cloud reset). Run after part 40.
--
-- Deletes every Cloud API key on every account and turns Cloud off on the
-- server side. Local (127.0.0.1:8787) is not touched: it never goes through
-- Supabase, and its lsk_ token lives on the desktop only.
--
-- Paid access (api_access) is kept, so people can make new keys later.
--
-- The Cloud switch itself is per device in localStorage (switch2_remote_enabled),
-- so SQL can't flip it. Instead step 4 makes the server treat "no live key" as
-- Cloud off: an app that still has the switch on publishes nothing, so nobody
-- shows as online and no state is stored.

begin;

-- 1. All keys, revoked or not. The edge function, remote_read_state and
--    remote_channel all look keys up here, so every Cloud caller is locked out.
delete from public.remote_api_keys;

-- 2. Commands still waiting in the queue.
delete from public.remote_commands;

-- 3. Mark every rig offline and drop the stored state.
update public.remote_state
   set enabled = false, state = '{}'::jsonb, updated_at = now();

-- 4. Rotate the broadcast tokens. Overlays already subscribed keep listening
--    on the old token until the app restarts and fetches a new one; a reader
--    needs a valid key to learn the new token.
delete from public.remote_channels;

-- 5. From now on, no live key means Cloud is off for that account, whatever
--    the switch on the phone says. Same signature, so the app needs no change.
create or replace function public.remote_publish_state(p_enabled boolean, p_state jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  on_ boolean;
begin
  if uid is null then raise exception 'not signed in'; end if;
  on_ := p_enabled and exists (
    select 1 from remote_api_keys where user_id = uid and revoked_at is null
  );
  insert into remote_state (user_id, enabled, state, updated_at)
  values (uid, on_, case when on_ then coalesce(p_state, '{}'::jsonb) else '{}'::jsonb end, now())
  on conflict (user_id) do update
     set enabled = excluded.enabled, state = excluded.state, updated_at = now();
end $$;

revoke all on function public.remote_publish_state(boolean, jsonb) from public, anon;
grant execute on function public.remote_publish_state(boolean, jsonb) to authenticated;

commit;

-- Check: all three should be 0.
select (select count(*) from public.remote_api_keys)              as keys_left,
       (select count(*) from public.remote_state where enabled)    as cloud_on,
       (select count(*) from public.remote_channels)               as channels;
