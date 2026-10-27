-- PHASE 3 — part 41 (cloud on demand). Run after part 40. Safe to rerun.
--
-- The app no longer publishes rig state when nobody is reading it, and no
-- longer polls remote_commands every 2.5s (Realtime only, with a sweep just
-- while Realtime is down). An app with Cloud on and nobody using it now costs
-- one quiet websocket instead of ~40 MB of PostgREST egress a day.
--
-- Readers that subscribe to the push channel join its presence, and the app
-- broadcasts only while one is there. Readers that poll (remote_read_state,
-- the rig-api GET /v1/state) find the state stale and wake the app through
-- this function, which broadcasts a "wake" on the account's push channel.
--
-- Needs Realtime's realtime.send (Supabase has it). If it's missing the wake
-- is a no-op and polling readers see online:false; push readers still work.

create or replace function public.remote_wake(p_user uuid)
returns void language plpgsql security definer
set search_path = public, extensions as $$
begin
  perform realtime.send(
    jsonb_build_object('at', now()),
    'wake',
    'rig:' || remote_ensure_channel(p_user),
    false   -- public channel, same as the app and overlays use
  );
exception when others then
  null;     -- a missed wake only means one stale read
end $$;

revoke all on function public.remote_wake(uuid) from public, anon, authenticated;
grant execute on function public.remote_wake(uuid) to service_role;   -- rig-api

create or replace function public.remote_read_state(p_key text)
returns jsonb language plpgsql security definer
set search_path = public, extensions as $$
declare
  k       remote_api_keys;
  st      remote_state;
  u       remote_usage;
  online  boolean;
  result  jsonb;
  now_ts  timestamptz := now();
  today   date := (now_ts at time zone 'utc')::date;
  mon     date := date_trunc('month', now_ts at time zone 'utc')::date;
  used    bigint;
  sz      int;
  -- Tune these.
  min_interval      constant interval := interval '5 seconds';
  monthly_cap_bytes constant bigint   := 200 * 1024 * 1024;   -- 200 MB
  header_bytes      constant int      := 450;                 -- est response overhead per read
begin
  if p_key is null or p_key !~ '^skr_[A-Za-z0-9]{20,64}$' then
    raise exception 'bad key' using errcode = '28000';
  end if;

  select * into k from remote_api_keys
   where key_hash = encode(digest(p_key, 'sha256'), 'hex') and revoked_at is null;
  if k.id is null then
    raise exception 'bad key' using errcode = '28000';
  end if;

  -- 1. Minimum interval between served reads (throttled calls don't write).
  select * into u from remote_usage where user_id = k.user_id and day = today;
  if u.user_id is not null and u.last_read_at is not null
     and u.last_read_at > now_ts - min_interval then
    perform set_config('response.status', '429', true);
    return jsonb_build_object(
      'error', 'rate_limited',
      'retry_after', ceil(extract(epoch from (u.last_read_at + min_interval - now_ts)))::int,
      'hint', 'cloud reads are throttled; use Local (127.0.0.1:8787) or the Realtime push'
    );
  end if;

  -- 2. Monthly byte budget.
  select coalesce(bytes, 0) into used from remote_month where user_id = k.user_id and month = mon;
  if coalesce(used, 0) >= monthly_cap_bytes then
    perform set_config('response.status', '429', true);
    return jsonb_build_object(
      'error', 'monthly_limit',
      'hint', 'monthly cloud read budget used up; use Local or the Realtime push, or wait for the next month'
    );
  end if;

  select * into st from remote_state where user_id = k.user_id;
  online := st.user_id is not null and st.enabled and st.updated_at > now_ts - interval '45 seconds';

  -- The app only writes remote_state while someone is reading it. Older than
  -- 30s means nobody has been: wake it. The app then keeps it fresh (20s
  -- heartbeat) for 90s after each wake, so a steady poller never re-wakes it,
  -- and this read's answer may be stale but the next one won't be.
  if st.user_id is null or st.updated_at < now_ts - interval '30 seconds' then
    perform remote_wake(k.user_id);
  end if;
  result := jsonb_build_object(
    'online', coalesce(online, false),
    'remote_enabled', coalesce(st.enabled, false),
    'updated_at', st.updated_at,
    'state', case when online then st.state else null end
  );

  -- Bill this served read: its JSON size + a header estimate.
  sz := octet_length(result::text) + header_bytes;
  insert into remote_usage (user_id, day, reads, last_read_at)
    values (k.user_id, today, 1, now_ts)
    on conflict (user_id, day) do update set reads = remote_usage.reads + 1, last_read_at = now_ts;
  insert into remote_month (user_id, month, bytes, reads)
    values (k.user_id, mon, sz, 1)
    on conflict (user_id, month) do update
      set bytes = remote_month.bytes + sz, reads = remote_month.reads + 1;

  if k.last_used_at is null or k.last_used_at < now_ts - interval '1 minute' then
    update remote_api_keys set last_used_at = now_ts where id = k.id;
  end if;

  return result;
end $$;

revoke all on function public.remote_read_state(text) from public;
grant execute on function public.remote_read_state(text) to anon, authenticated;
