-- PHASE 1 — part 31 (remote control). Run after part 30.
--
-- Lets a person control their OWN rig through an API (Home Assistant,
-- scripts, Shortcuts...) while their app is open and connected to it.
-- Nothing here talks to a rig. The path is:
--
--   caller --(API key)--> edge function rig-api --> remote_commands row
--     --(Realtime)--> the owner's app --> the same code the buttons use --> rig
--
-- Three tables:
--   remote_api_keys  keys the owner made in the app. Only a SHA-256 of each
--                    key is stored, so a database leak leaks no working key.
--   remote_commands  one row per command. The edge function inserts it, the
--                    app claims it, runs it and writes the result back. Also
--                    the activity log the app shows.
--   remote_state     the rig's live state, published by the app every few
--                    seconds while remote control is on. Read by the API.
--
-- Rules that keep it safe live here, not in the app:
--   * only the service role (the edge function) can create commands
--   * a command can be claimed once, and only within 6 seconds of being
--     sent, so a phone that comes back online later never runs old commands
--   * at most 10 live keys per account
--
-- Also needs: Realtime turned on for remote_commands (the ALTER PUBLICATION
-- at the bottom does it), and the edge function in supabase/functions/rig-api.

-- ------------------------------------------------------------------- keys

create table if not exists public.remote_api_keys (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 40),
  key_hash     text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  key_hint     text not null check (length(key_hint) between 1 and 8),
  scope        text not null check (scope in ('read', 'settings', 'fire')),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
create index if not exists remote_api_keys_user_idx on public.remote_api_keys (user_id);

alter table public.remote_api_keys enable row level security;

drop policy if exists remote_api_keys_select on public.remote_api_keys;
create policy remote_api_keys_select on public.remote_api_keys for select
  using (user_id = auth.uid());

-- Reads only, and never the hash. Creating and revoking go through the
-- functions below, which check the limits.
revoke all on public.remote_api_keys from anon, authenticated;
grant select (id, user_id, name, key_hint, scope, created_at, last_used_at, revoked_at)
  on public.remote_api_keys to authenticated;

-- The app makes the key, hashes it, and sends only the hash and the last few
-- characters (so you can tell keys apart in the list).
create or replace function public.remote_create_key(
  p_name text, p_scope text, p_hash text, p_hint text
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_id uuid;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if (select count(*) from remote_api_keys where user_id = uid and revoked_at is null) >= 10 then
    raise exception 'You already have 10 keys. Delete one first.';
  end if;
  insert into remote_api_keys (user_id, name, key_hash, key_hint, scope)
  values (uid, btrim(p_name), lower(p_hash), p_hint, p_scope)
  returning id into new_id;
  return new_id;
end $$;

create or replace function public.remote_revoke_key(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update remote_api_keys set revoked_at = now()
   where id = p_id and user_id = auth.uid() and revoked_at is null;
end $$;

revoke all on function public.remote_create_key(text, text, text, text) from public, anon;
revoke all on function public.remote_revoke_key(uuid) from public, anon;
grant execute on function public.remote_create_key(text, text, text, text) to authenticated;
grant execute on function public.remote_revoke_key(uuid) to authenticated;

-- --------------------------------------------------------------- commands

create table if not exists public.remote_commands (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  key_id      uuid references public.remote_api_keys(id) on delete set null,
  key_name    text,
  action      text not null check (length(action) between 1 and 40),
  args        jsonb not null default '{}'::jsonb check (pg_column_size(args) < 4096),
  status      text not null default 'pending'
              check (status in ('pending', 'running', 'done', 'failed', 'expired')),
  result      jsonb,
  error       text,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists remote_commands_user_idx on public.remote_commands (user_id, created_at desc);
create index if not exists remote_commands_key_idx on public.remote_commands (key_id, created_at desc);

alter table public.remote_commands enable row level security;

-- The owner sees their own (Realtime delivers through this policy too).
drop policy if exists remote_commands_select on public.remote_commands;
create policy remote_commands_select on public.remote_commands for select
  using (user_id = auth.uid());

revoke all on public.remote_commands from anon, authenticated;
grant select on public.remote_commands to authenticated;

-- The app takes a command. Only once (pending -> running), only for its own
-- account, and only while it's fresh: a command that sat for more than 6
-- seconds is marked expired instead, so nothing old ever reaches a rig.
create or replace function public.remote_claim(p_id uuid)
returns public.remote_commands language plpgsql security definer set search_path = public as $$
declare
  row remote_commands;
begin
  update remote_commands set status = 'running'
   where id = p_id and user_id = auth.uid() and status = 'pending'
     and created_at > now() - interval '6 seconds'
  returning * into row;
  if row.id is null then
    update remote_commands set status = 'expired', finished_at = now()
     where id = p_id and user_id = auth.uid() and status = 'pending';
  end if;
  return row;
end $$;

create or replace function public.remote_finish(
  p_id uuid, p_ok boolean, p_result jsonb, p_error text
)
returns void language plpgsql security definer set search_path = public as $$
begin
  update remote_commands
     set status = case when p_ok then 'done' else 'failed' end,
         result = case when pg_column_size(p_result) < 16384 then p_result end,
         error = left(p_error, 300),
         finished_at = now()
   where id = p_id and user_id = auth.uid() and status = 'running';
end $$;

revoke all on function public.remote_claim(uuid) from public, anon;
revoke all on function public.remote_finish(uuid, boolean, jsonb, text) from public, anon;
grant execute on function public.remote_claim(uuid) to authenticated;
grant execute on function public.remote_finish(uuid, boolean, jsonb, text) to authenticated;

-- ------------------------------------------------------------------ state

create table if not exists public.remote_state (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  enabled    boolean not null default false,
  state      jsonb not null default '{}'::jsonb check (pg_column_size(state) < 16384),
  updated_at timestamptz not null default now()
);

alter table public.remote_state enable row level security;

drop policy if exists remote_state_select on public.remote_state;
create policy remote_state_select on public.remote_state for select
  using (user_id = auth.uid());

revoke all on public.remote_state from anon, authenticated;
grant select on public.remote_state to authenticated;

create or replace function public.remote_publish_state(p_enabled boolean, p_state jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in'; end if;
  insert into remote_state (user_id, enabled, state, updated_at)
  values (uid, p_enabled, case when p_enabled then coalesce(p_state, '{}'::jsonb) else '{}'::jsonb end, now())
  on conflict (user_id) do update
     set enabled = excluded.enabled, state = excluded.state, updated_at = now();
end $$;

revoke all on function public.remote_publish_state(boolean, jsonb) from public, anon;
grant execute on function public.remote_publish_state(boolean, jsonb) to authenticated;

-- The edge function runs as the service role.
grant all on public.remote_api_keys, public.remote_commands, public.remote_state to service_role;

-- -------------------------------------------------------------- realtime

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and tablename = 'remote_commands') then
    alter publication supabase_realtime add table public.remote_commands;
  end if;
end $$;

-- ---------------------------------------------------------------- cleanup

-- The log only needs to be recent: every 15 minutes, keeping the last 15. Skipped
-- where pg_cron isn't installed.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('prune-remote-commands', '*/15 * * * *',
      $job$ delete from public.remote_commands where created_at < now() - interval '15 minutes'; $job$);
  end if;
end $$;
