-- PHASE 2 (push) — part 38 (per-account channel token). Run after part 37.
--
-- Realtime push: the app broadcasts rig state to a Supabase Realtime channel
-- and readers (overlays, scripts) subscribe, instead of polling
-- remote_read_state every second. Those readers hold an API key but aren't
-- logged in, so they can't ride the owner's auth onto the channel. Instead each
-- account has one unguessable channel token: a reader trades its key for the
-- token once (remote_channel), then subscribes to the broadcast channel named
-- by it. Same security model as the key — knowing the token means you held a
-- valid key — and the channel only carries rig state (temperature), which is
-- low-sensitivity. Commands are unchanged: they still go through the key-authed
-- edge function.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.remote_channels (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  token      text not null,
  created_at timestamptz not null default now()
);

alter table public.remote_channels enable row level security;
-- Nobody reads this table directly; the functions below hand out the token.
revoke all on public.remote_channels from anon, authenticated;
grant all on public.remote_channels to service_role;

-- Make (or fetch) a user's channel token. Internal; the two wrappers call it.
create or replace function public.remote_ensure_channel(p_user uuid)
returns text language plpgsql security definer
set search_path = public, extensions as $$
declare
  t text;
begin
  select token into t from remote_channels where user_id = p_user;
  if t is null then
    t := encode(gen_random_bytes(16), 'hex');
    insert into remote_channels (user_id, token) values (p_user, t)
      on conflict (user_id) do update set token = remote_channels.token
      returning token into t;
  end if;
  return t;
end $$;

-- The app (signed in) gets its own channel token to broadcast on.
create or replace function public.my_channel()
returns text language plpgsql security definer
set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in'; end if;
  return remote_ensure_channel(uid);
end $$;

-- A reader trades a valid API key for the account's channel token. Callable
-- with the anon key, since the API key is the password (same check as part 33).
create or replace function public.remote_channel(p_key text)
returns text language plpgsql security definer
set search_path = public, extensions as $$
declare
  k remote_api_keys;
begin
  if p_key is null or p_key !~ '^skr_[A-Za-z0-9]{20,64}$' then
    raise exception 'bad key' using errcode = '28000';
  end if;
  select * into k from remote_api_keys
   where key_hash = encode(digest(p_key, 'sha256'), 'hex') and revoked_at is null;
  if k.id is null then
    raise exception 'bad key' using errcode = '28000';
  end if;
  return remote_ensure_channel(k.user_id);
end $$;

revoke all on function public.remote_ensure_channel(uuid) from public, anon, authenticated;
revoke all on function public.my_channel() from public, anon;
grant execute on function public.my_channel() to authenticated;
revoke all on function public.remote_channel(text) from public;
grant execute on function public.remote_channel(text) to anon, authenticated;
