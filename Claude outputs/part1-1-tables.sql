-- PHASE 1 — part 1 of 6 (1-tables). Run in order.

create extension if not exists citext;

create or replace function public.gen_friend_code()
returns text language sql volatile as $$
  select string_agg(
    substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ', (random()*30)::int + 1, 1), ''
  ) from generate_series(1,8);
$$;

create table if not exists public.profiles (
  id               uuid primary key references auth.users(id) on delete cascade,
  anon_number      int generated always as identity,
  display_name     citext unique,            -- null until you approve a name
  friend_code      text unique not null default public.gen_friend_code(),
  show_on_global   boolean not null default true,
  publish_profiles boolean not null default true,
  created_at       timestamptz not null default now()
);

create table if not exists public.devices (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references public.profiles(id) on delete cascade,
  device_type         text not null check (device_type in ('switch2','switchgo')),
  match_keys          text[] not null default '{}',   -- name fingerprints, max 5
  nickname            text,
  share_code          text,                  -- all 5 profiles, opaque to the server
  profiles_updated_at timestamptz,
  created_at          timestamptz not null default now()
);
create index if not exists devices_user_idx on public.devices (user_id);
create index if not exists devices_keys_idx on public.devices using gin (match_keys);

create table if not exists public.device_stats (
  device_id     uuid primary key references public.devices(id) on delete cascade,
  total_cycles  int    not null default 0,
  most_in_day   int    not null default 0,
  charge_cycles int    not null default 0,
  total_seconds bigint not null default 0,
  fav_temp      int,
  fav_profile   smallint,
  fav_hold      int,
  updated_at    timestamptz not null default now()
);

create table if not exists public.stat_snapshots (
  device_id     uuid not null references public.devices(id) on delete cascade,
  captured_on   date not null,
  total_cycles  int,
  total_seconds bigint,
  primary key (device_id, captured_on)
);

create table if not exists public.friendships (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  friend_id  uuid not null references public.profiles(id) on delete cascade,
  status     text not null check (status in ('pending','accepted')),
  created_at timestamptz not null default now(),
  primary key (user_id, friend_id),
  check (user_id <> friend_id)
);
create index if not exists friendships_friend_idx on public.friendships (friend_id);

create table if not exists public.name_requests (
  user_id        uuid primary key references public.profiles(id) on delete cascade,
  requested_name citext not null,
  status         text not null default 'pending'
                   check (status in ('pending','approved','rejected')),
  reject_reason  text,
  created_at     timestamptz not null default now(),
  reviewed_at    timestamptz
);

create table if not exists public.blocked_names (pattern citext primary key);
