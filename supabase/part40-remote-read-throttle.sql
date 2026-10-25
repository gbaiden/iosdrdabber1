-- PHASE 3 — part 40 (hard per-account throttle on cloud reads).
-- Supersedes the remote_read_state body from part 39. Run after part 38.
-- Safe to run standalone and more than once.
--
-- Why: remote_read_state is the anon-callable PostgREST path that overlays,
-- scripts and the Stream Deck use to read rig state. It is NOT counted against
-- the edge-function cap, but it still produces PostgREST EGRESS — and a single
-- old script polling once a second is ~130 MB/day of it. Push (part 38) and the
-- Local server are the right answers for frequent updates; this makes the cloud
-- read path deliberately unattractive for high-frequency polling so one caller
-- can't run up the shared free-plan egress.
--
-- How: two per-account limits, checked BEFORE the state blob is built, so an
-- over-limit call returns a tiny 429 body instead of ~1.5 KB of state.
--   1. Minimum interval between SERVED reads (default 5s) — caps the poll rate.
--      A 1/sec poller is served once every 5s; the 4 in between get a tiny 429.
--   2. Daily cap on SERVED reads (default 10,000/account, UTC day) — a backstop.
-- Neither touches the Realtime push path: a push overlay reads only on connect
-- and the rare resync (>=15s apart), far under these limits. Power users who
-- want fast updates use Local (127.0.0.1), which never touches Supabase.
--
-- Tuning: lower MIN_INTERVAL / DAILY_CAP below to make it harsher. A throttled
-- call still costs request overhead we can't remove on the free plan, so the
-- durable fix remains: your own overlays on push/local, the cloud path capped.

-- Make sure the usage table and its columns exist (part34 creates the table,
-- part39 adds reads; recreate defensively so part40 runs in any order).
create table if not exists public.remote_usage (
  user_id uuid not null references public.profiles(id) on delete cascade,
  day     date not null default (now() at time zone 'utc')::date,
  calls   int  not null default 0,
  primary key (user_id, day)
);
alter table public.remote_usage enable row level security;
drop policy if exists remote_usage_select on public.remote_usage;
create policy remote_usage_select on public.remote_usage for select using (user_id = auth.uid());
revoke all on public.remote_usage from anon, authenticated;
grant select on public.remote_usage to authenticated;
grant all on public.remote_usage to service_role;

alter table public.remote_usage add column if not exists reads        int         not null default 0;
alter table public.remote_usage add column if not exists last_read_at timestamptz;

create or replace function public.remote_read_state(p_key text)
returns jsonb language plpgsql security definer
set search_path = public, extensions as $$
declare
  k      remote_api_keys;
  st     remote_state;
  u      remote_usage;
  online boolean;
  today  date     := (now() at time zone 'utc')::date;
  -- Tune these two to taste. Lower = harsher on cloud polling.
  min_interval constant interval := interval '5 seconds';
  daily_cap    constant int      := 10000;
begin
  if p_key is null or p_key !~ '^skr_[A-Za-z0-9]{20,64}$' then
    raise exception 'bad key' using errcode = '28000';
  end if;

  select * into k from remote_api_keys
   where key_hash = encode(digest(p_key, 'sha256'), 'hex') and revoked_at is null;
  if k.id is null then
    raise exception 'bad key' using errcode = '28000';
  end if;

  select * into u from remote_usage where user_id = k.user_id and day = today;

  -- 1. Minimum interval between served reads. Throttled calls return a tiny
  --    body with a 429 and do NOT advance last_read_at, so the window is always
  --    measured from the last SERVED read.
  if u.user_id is not null and u.last_read_at is not null
     and u.last_read_at > now() - min_interval then
    perform set_config('response.status', '429', true);
    return jsonb_build_object(
      'error', 'rate_limited',
      'retry_after', ceil(extract(epoch from (u.last_read_at + min_interval - now())))::int,
      'hint', 'cloud reads are throttled; use Local (127.0.0.1:8787) or the Realtime push for frequent updates'
    );
  end if;

  -- 2. Daily served-read backstop.
  if coalesce(u.reads, 0) >= daily_cap then
    perform set_config('response.status', '429', true);
    return jsonb_build_object(
      'error', 'daily_read_limit',
      'hint', 'daily cloud read limit reached; use Local or the Realtime push'
    );
  end if;

  -- Count this served read and stamp the clock.
  insert into remote_usage (user_id, day, reads, last_read_at)
    values (k.user_id, today, 1, now())
    on conflict (user_id, day)
    do update set reads = remote_usage.reads + 1, last_read_at = now();

  -- "Last used" only needs to be roughly right.
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update remote_api_keys set last_used_at = now() where id = k.id;
  end if;

  select * into st from remote_state where user_id = k.user_id;
  online := st.user_id is not null and st.enabled and st.updated_at > now() - interval '45 seconds';

  return jsonb_build_object(
    'online', coalesce(online, false),
    'remote_enabled', coalesce(st.enabled, false),
    'updated_at', st.updated_at,
    'state', case when online then st.state else null end
  );
end $$;

revoke all on function public.remote_read_state(text) from public;
grant execute on function public.remote_read_state(text) to anon, authenticated;
