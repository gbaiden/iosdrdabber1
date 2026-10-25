-- PHASE 3 — part 40 (cloud read throttle + 200 MB/month per-account budget).
-- Supersedes the remote_read_state body from part 39. Run after part 38.
-- Safe to run standalone and more than once.
--
-- Why: remote_read_state is the anon PostgREST path overlays/scripts/Stream Deck
-- use to read rig state, and every call is PostgREST EGRESS (~1.2 KB each). The
-- free plan has 5 GB/month total. Budgeting 25 cloud users at ~200 MB each keeps
-- the whole org inside that. Push (part 38) and Local are the paths for frequent
-- or heavy use; the cloud read path is deliberately capped.
--
-- Two limits, both checked BEFORE the state blob is built, so an over-limit call
-- returns a tiny 429 (not ~1.2 KB of state) AND does no write (throttled calls
-- stay cheap and aren't billed):
--   1. Minimum interval between served reads (default 5s) — caps the poll rate.
--   2. 200 MB per account per CALENDAR MONTH (UTC) of served-read bytes — the
--      real budget. Each served read bills its actual JSON size + a header
--      estimate against remote_month. Over budget -> 429 until the month rolls.
--
-- Push overlays never hit either (they read on connect + the rare resync). A
-- tight poller burns the month in ~2 days and is then refused -> use Local.
-- Honest ceiling: a client that ignores the 429 and keeps calling still costs
-- request/response header overhead we can't strip on the free plan; the cap
-- kills the big payloads and bounds every account, the true zero is Local.
--
-- Tune: MONTHLY_CAP_BYTES / min_interval below.

-- remote_usage holds the 5s-interval clock (part34 table; part39 added reads).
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

-- remote_month holds the monthly byte budget. NOT pruned by part32 (which keeps
-- remote_usage to today+yesterday), so the month total survives.
create table if not exists public.remote_month (
  user_id uuid   not null references public.profiles(id) on delete cascade,
  month   date   not null,                 -- first day of the UTC month
  bytes   bigint not null default 0,
  reads   int    not null default 0,
  primary key (user_id, month)
);
alter table public.remote_month enable row level security;
drop policy if exists remote_month_select on public.remote_month;
create policy remote_month_select on public.remote_month for select using (user_id = auth.uid());
revoke all on public.remote_month from anon, authenticated;
grant select on public.remote_month to authenticated;
grant all on public.remote_month to service_role;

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

-- Keep remote_month tidy: drop months older than the last two (if pg_cron is on).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'prune-remote-month') then
      perform cron.unschedule('prune-remote-month');
    end if;
    perform cron.schedule('prune-remote-month', '30 0 1 * *',
      $job$ delete from public.remote_month where month < date_trunc('month', now() at time zone 'utc')::date - interval '1 month'; $job$);
  end if;
end $$;
