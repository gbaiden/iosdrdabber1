-- PHASE 3 — part 42 (blocking). Run after part 41. Safe to rerun.
--
-- Lets the admin panel block an IP address (or a range, like 1.2.3.0/24) and
-- block an account outright. Accounts are anonymous and free to make, so an
-- account block alone is easy to dodge; the IP block is what stops someone
-- making a fresh account.
--
-- How: PostgREST runs public.api_gate() before every /rest/v1 request (table
-- reads, writes and RPCs, which is the whole app plus remote_read_state).
-- A blocked IP or account gets a 403 and the request never reaches a table.
-- rig-api checks the same lists itself (api_is_blocked), since it talks to
-- the database as service_role, which the gate lets through.
--
-- NOT covered: /auth/v1 (sign in) and Realtime websockets. A blocked client
-- can still sign in and open a socket, it just can't read or write anything.
-- A blocked request still costs a few hundred bytes of egress for the 403, so
-- this stops abuse, not an old client that keeps knocking.
--
-- It also remembers which IPs each signed in account has used (seen_ips, 30
-- days), so the panel can show an account's IPs next to the block button.
-- That is only written on requests that write anyway (stat syncs, settings,
-- remote commands): GET requests run read only and are skipped.

-- ------------------------------------------------------------ tables

create table if not exists public.blocked_ips (
  ip          cidr primary key,          -- a single address is stored as /32 or /128
  note        text,
  created_at  timestamptz not null default now()
);

create table if not exists public.blocked_accounts (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  note        text,
  created_at  timestamptz not null default now()
);

create table if not exists public.seen_ips (
  user_id     uuid not null references auth.users(id) on delete cascade,
  ip          inet not null,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  primary key (user_id, ip)
);
create index if not exists seen_ips_ip on public.seen_ips (ip);

-- Nobody but service_role (the admin panel, rig-api) and the definer
-- functions below can touch these.
alter table public.blocked_ips      enable row level security;
alter table public.blocked_accounts enable row level security;
alter table public.seen_ips         enable row level security;
revoke all on public.blocked_ips, public.blocked_accounts, public.seen_ips from public, anon, authenticated;
grant all on public.blocked_ips, public.blocked_accounts, public.seen_ips to service_role;

-- ------------------------------------------------------------ helpers

-- The caller's IP from the request headers PostgREST hands over. Supabase
-- sits behind Cloudflare, so cf-connecting-ip is the real client when it's
-- there; x-forwarded-for's first entry otherwise. Null if none parse.
create or replace function public.request_ip()
returns inet language plpgsql stable set search_path = public as $$
declare
  h   json;
  raw text;
begin
  begin
    h := nullif(current_setting('request.headers', true), '')::json;
  exception when others then
    return null;
  end;
  if h is null then return null; end if;
  raw := coalesce(
    nullif(trim(h ->> 'cf-connecting-ip'), ''),
    nullif(trim(split_part(h ->> 'x-forwarded-for', ',', 1)), ''),
    nullif(trim(h ->> 'x-real-ip'), '')
  );
  if raw is null then return null; end if;
  begin
    return raw::inet;
  exception when others then
    return null;
  end;
end $$;

-- Whether an account or IP is blocked. rig-api calls this (service_role).
create or replace function public.api_is_blocked(p_user uuid, p_ip text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  a inet;
begin
  if p_user is not null and exists (select 1 from blocked_accounts where user_id = p_user) then
    return true;
  end if;
  begin
    a := nullif(trim(split_part(coalesce(p_ip, ''), ',', 1)), '')::inet;
  exception when others then
    a := null;
  end;
  return a is not null and exists (select 1 from blocked_ips where a <<= ip);
end $$;

revoke all on function public.api_is_blocked(uuid, text) from public, anon, authenticated;
grant execute on function public.api_is_blocked(uuid, text) to service_role;

-- ------------------------------------------------------------ the gate

-- Runs before every PostgREST request. Must never fail by accident: an error
-- here takes the whole API down for everyone, so everything except the
-- deliberate 403 is wrapped.
create or replace function public.api_gate()
returns void language plpgsql security definer set search_path = public as $$
declare
  v_role    text;
  v_uid     uuid;
  v_ip      inet;
  blocked   boolean := false;
begin
  begin
    v_role := coalesce(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'role', '');
    -- The admin panel and edge functions are never blocked.
    if v_role = 'service_role' then return; end if;
    v_uid := nullif(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub', '')::uuid;
    v_ip  := request_ip();

    blocked := (v_uid is not null and exists (select 1 from blocked_accounts b where b.user_id = v_uid))
            or (v_ip  is not null and exists (select 1 from blocked_ips b where v_ip <<= b.ip));

    -- Remember the IP, at most every 15 minutes per account and IP, and only
    -- when this request may write (GETs are read only).
    if not blocked and v_uid is not null and v_ip is not null
       and current_setting('transaction_read_only', true) = 'off' then
      insert into seen_ips (user_id, ip) values (v_uid, v_ip)
      on conflict (user_id, ip) do update set last_seen = now()
        where seen_ips.last_seen < now() - interval '15 minutes';
    end if;
  exception when others then
    -- Not a real user (FK), a bad claim, anything: let the request through.
    blocked := coalesce(blocked, false);
  end;

  if blocked then
    raise sqlstate 'PT403' using
      message = 'blocked',
      detail  = 'This account or network has been blocked.',
      hint    = 'Contact the developer if you think this is a mistake.';
  end if;
end $$;

revoke all on function public.api_gate() from public;
grant execute on function public.api_gate() to anon, authenticated, service_role;

-- Switch it on. PostgREST picks it up on the reload below.
alter role authenticator set pgrst.db_pre_request = 'public.api_gate';
notify pgrst, 'reload config';

-- ------------------------------------------------------------ prune

do $$
begin
  if exists (select 1 from cron.job where jobname = 'prune-seen-ips') then
    perform cron.unschedule('prune-seen-ips');
  end if;
end $$;

select cron.schedule(
  'prune-seen-ips',
  '17 4 * * *',
  $job$ delete from public.seen_ips where last_seen < now() - interval '30 days'; $job$
);

-- ------------------------------------------------------------ undo
-- To turn the gate off without dropping anything:
--   alter role authenticator reset pgrst.db_pre_request;
--   notify pgrst, 'reload config';
