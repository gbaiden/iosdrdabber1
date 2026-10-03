-- ============================================================================
-- SOCIAL FEATURE — PHASE 1
-- Paste this whole file into the Supabase SQL editor and hit Run. Once.
--
-- Creates: tables, row level security, permissions, the two RPCs, the
-- monotonic stat guard, and the two scheduled jobs.
--
-- Safe to re-run: everything is guarded with "if not exists" / "or replace".
-- ============================================================================

create extension if not exists citext;

-- ============================================================================
-- 1. TABLES
-- ============================================================================

-- Friend codes: 8 chars from a 31-char alphabet with no 0/O/1/I, so nobody
-- misreads one out loud. ~850 billion combinations.
create or replace function public.gen_friend_code()
returns text language sql volatile as $$
  select string_agg(
    substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ', (random()*30)::int + 1, 1), ''
  ) from generate_series(1,8);
$$;

-- A row here means the user opted in. No row means they never joined.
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

-- One row per device per day. Powers the weekly and monthly boards.
create table if not exists public.stat_snapshots (
  device_id     uuid not null references public.devices(id) on delete cascade,
  captured_on   date not null,
  total_cycles  int,
  total_seconds bigint,
  primary key (device_id, captured_on)
);

-- Request inserts (A,B,'pending'). Accepting flips it to 'accepted' and adds
-- (B,A,'accepted'), so friends always have two rows and "my friends" is a
-- single indexed lookup.
create table if not exists public.friendships (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  friend_id  uuid not null references public.profiles(id) on delete cascade,
  status     text not null check (status in ('pending','accepted')),
  created_at timestamptz not null default now(),
  primary key (user_id, friend_id),
  check (user_id <> friend_id)
);
create index if not exists friendships_friend_idx on public.friendships (friend_id);

-- user_id as primary key is what enforces "one pending request at a time".
-- Resubmitting is an upsert that overwrites, so it cannot be stacked.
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

-- ============================================================================
-- 2. MONOTONIC STAT GUARD
--
-- Device counters only ever go up. If a lower number arrives, it is a
-- different rig, a factory reset, or someone's friend's device. Clamp rather
-- than reject, so the other fields still update.
-- ============================================================================

create or replace function public.guard_monotonic_stats()
returns trigger language plpgsql as $$
begin
  if new.total_cycles  < old.total_cycles  then new.total_cycles  := old.total_cycles;  end if;
  if new.most_in_day   < old.most_in_day   then new.most_in_day   := old.most_in_day;   end if;
  if new.charge_cycles < old.charge_cycles then new.charge_cycles := old.charge_cycles; end if;
  if new.total_seconds < old.total_seconds then new.total_seconds := old.total_seconds; end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_guard_monotonic_stats on public.device_stats;
create trigger trg_guard_monotonic_stats
  before update on public.device_stats
  for each row execute function public.guard_monotonic_stats();

-- "My device was reset." Wipes the row so the next sync inserts fresh.
-- Inserts are not guarded, only updates, so this is all it takes.
create or replace function public.reset_device_baseline(p_device_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from devices where id = p_device_id and user_id = auth.uid()
  ) then
    raise exception 'not your device';
  end if;
  delete from stat_snapshots where device_id = p_device_id;
  delete from device_stats   where device_id = p_device_id;
end $$;

-- ============================================================================
-- 3. ROW LEVEL SECURITY
--
-- This is the part that actually protects the data. The anon key in the app
-- is public; these policies are the only thing standing between a stranger
-- and everyone's rows.
-- ============================================================================

alter table public.profiles       enable row level security;
alter table public.devices        enable row level security;
alter table public.device_stats   enable row level security;
alter table public.stat_snapshots enable row level security;
alter table public.friendships    enable row level security;
alter table public.name_requests  enable row level security;
alter table public.blocked_names  enable row level security;

-- Helper: is this user an accepted friend of mine?
create or replace function public.is_friend(target uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from friendships
    where user_id = auth.uid() and friend_id = target and status = 'accepted'
  );
$$;

-- ---------------------------------------------------------------- profiles
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select
  using (
    id = auth.uid()                -- always see yourself
    or show_on_global = true       -- opted into the public board
    or public.is_friend(id)        -- or we are friends
  );

drop policy if exists profiles_insert on public.profiles;
create policy profiles_insert on public.profiles for insert
  with check (id = auth.uid());

drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists profiles_delete on public.profiles;
create policy profiles_delete on public.profiles for delete
  using (id = auth.uid());

-- ---------------------------------------------------------------- devices
-- A friend sees your rigs only if you have publishing switched on.
drop policy if exists devices_select on public.devices;
create policy devices_select on public.devices for select
  using (
    user_id = auth.uid()
    or exists (
      select 1 from profiles p
      where p.id = devices.user_id
        and (p.show_on_global = true or public.is_friend(p.id))
        and p.publish_profiles = true
    )
  );

drop policy if exists devices_write on public.devices;
create policy devices_write on public.devices for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------------------------------------------------------------- device_stats
drop policy if exists device_stats_select on public.device_stats;
create policy device_stats_select on public.device_stats for select
  using (exists (
    select 1 from devices d where d.id = device_stats.device_id
      and (d.user_id = auth.uid() or public.is_friend(d.user_id))
  ));

drop policy if exists device_stats_write on public.device_stats;
create policy device_stats_write on public.device_stats for all
  using (exists (
    select 1 from devices d where d.id = device_stats.device_id and d.user_id = auth.uid()
  ))
  with check (exists (
    select 1 from devices d where d.id = device_stats.device_id and d.user_id = auth.uid()
  ));

-- ---------------------------------------------------------------- stat_snapshots
-- Written by cron only. Nobody writes these from the client.
drop policy if exists stat_snapshots_select on public.stat_snapshots;
create policy stat_snapshots_select on public.stat_snapshots for select
  using (exists (
    select 1 from devices d where d.id = stat_snapshots.device_id and d.user_id = auth.uid()
  ));

-- ---------------------------------------------------------------- friendships
drop policy if exists friendships_select on public.friendships;
create policy friendships_select on public.friendships for select
  using (user_id = auth.uid() or friend_id = auth.uid());

drop policy if exists friendships_delete on public.friendships;
create policy friendships_delete on public.friendships for delete
  using (user_id = auth.uid() or friend_id = auth.uid());
-- No insert/update policy on purpose. Friending only happens through the
-- RPCs below, so nobody can add themselves to your friend list directly.

-- ---------------------------------------------------------------- name_requests
drop policy if exists name_requests_select on public.name_requests;
create policy name_requests_select on public.name_requests for select
  using (user_id = auth.uid());

drop policy if exists name_requests_upsert on public.name_requests;
create policy name_requests_upsert on public.name_requests for insert
  with check (user_id = auth.uid() and status = 'pending');

drop policy if exists name_requests_update on public.name_requests;
create policy name_requests_update on public.name_requests for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and status = 'pending');
-- Only you (via the dashboard, as service_role) can set approved/rejected.

-- ---------------------------------------------------------------- blocked_names
-- Readable so the client can pre-check a name. Nobody can write it.
drop policy if exists blocked_names_select on public.blocked_names;
create policy blocked_names_select on public.blocked_names for select using (true);

-- ============================================================================
-- 4. PERMISSIONS
--
-- "Automatically expose new tables" is off, which is the safer setting, so
-- access has to be granted explicitly. This is the second lock: a row needs
-- both a grant and a passing policy.
-- ============================================================================

grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on
  public.profiles, public.devices, public.device_stats, public.friendships,
  public.name_requests
to authenticated;

grant select on public.stat_snapshots, public.blocked_names to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ============================================================================
-- 5. RPCs
--
-- These run as the function owner, not the caller, which is how a friend code
-- can be looked up without making the profiles table readable by code. If the
-- client could query profiles by friend_code, anyone could walk the entire
-- user list.
-- ============================================================================

create or replace function public.request_friend(p_code text)
returns table (friend_id uuid, name text)
language plpgsql security definer set search_path = public as $$
declare
  target uuid;
begin
  select id into target from profiles
   where friend_code = upper(trim(p_code));

  if target is null       then raise exception 'no such friend code'; end if;
  if target = auth.uid()  then raise exception 'that is your own code'; end if;

  if exists (select 1 from friendships
              where user_id = auth.uid() and friendships.friend_id = target) then
    raise exception 'already requested or already friends';
  end if;

  -- If they already asked you, accept instead of creating a duplicate request.
  if exists (select 1 from friendships
              where user_id = target and friendships.friend_id = auth.uid()
                and status = 'pending') then
    update friendships set status = 'accepted'
      where user_id = target and friendships.friend_id = auth.uid();
    insert into friendships (user_id, friend_id, status)
      values (auth.uid(), target, 'accepted');
  else
    insert into friendships (user_id, friend_id, status)
      values (auth.uid(), target, 'pending');
  end if;

  return query
    select p.id, coalesce(p.display_name::text, 'Anonymous #' || p.anon_number)
      from profiles p where p.id = target;
end $$;

create or replace function public.accept_friend(p_requester uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from friendships
                  where user_id = p_requester and friend_id = auth.uid()
                    and status = 'pending') then
    raise exception 'no pending request from that user';
  end if;

  update friendships set status = 'accepted'
    where user_id = p_requester and friend_id = auth.uid();

  insert into friendships (user_id, friend_id, status)
    values (auth.uid(), p_requester, 'accepted')
    on conflict (user_id, friend_id) do update set status = 'accepted';
end $$;

-- Leaderboard. p_window: lifetime | weekly | monthly.  p_scope: global | friends.
--
-- Lifetime reads the raw counters. Weekly and monthly read the delta against
-- the newest snapshot at or before the cutoff, which is what keeps a used rig's
-- inherited odometer off those two boards. A user with no snapshot that old
-- falls back to their earliest one, and a brand new user scores 0 rather than
-- their whole lifetime total.
create or replace function public.get_leaderboard(
  p_window text default 'lifetime',
  p_scope  text default 'global',
  p_limit  int  default 100
)
returns table (user_id uuid, name text, cycles bigint, seconds bigint, is_me boolean)
language plpgsql security definer set search_path = public as $$
declare
  cutoff date;
begin
  if p_window not in ('lifetime','weekly','monthly') then
    raise exception 'bad window';
  end if;
  if p_scope not in ('global','friends') then
    raise exception 'bad scope';
  end if;

  cutoff := case p_window
              when 'weekly'  then current_date - 7
              when 'monthly' then current_date - 30
              else null end;

  return query
  with visible as (
    select p.id, p.anon_number, p.display_name
      from profiles p
     where p.id = auth.uid()
        or (p_scope = 'global'  and p.show_on_global = true)
        or (p_scope = 'friends' and public.is_friend(p.id))
  ),
  per_device as (
    select d.user_id,
           case when cutoff is null then s.total_cycles
                else greatest(s.total_cycles - coalesce(base.total_cycles, s.total_cycles), 0)
           end::bigint as cycles,
           case when cutoff is null then s.total_seconds
                else greatest(s.total_seconds - coalesce(base.total_seconds, s.total_seconds), 0)
           end::bigint as seconds
      from device_stats s
      join devices d on d.id = s.device_id
      join visible v on v.id = d.user_id
      left join lateral (
        select sn.total_cycles, sn.total_seconds
          from stat_snapshots sn
         where sn.device_id = s.device_id
         order by (sn.captured_on <= cutoff) desc, sn.captured_on desc
         limit 1
      ) base on cutoff is not null
  )
  select v.id,
         coalesce(v.display_name::text, 'Anonymous #' || v.anon_number),
         coalesce(sum(pd.cycles), 0)::bigint,
         coalesce(sum(pd.seconds), 0)::bigint,
         v.id = auth.uid()
    from visible v
    left join per_device pd on pd.user_id = v.id
   group by v.id, v.display_name, v.anon_number
   order by 3 desc, 4 desc
   limit least(p_limit, 500);
end $$;

grant execute on function
  public.request_friend(text),
  public.accept_friend(uuid),
  public.reset_device_baseline(uuid),
  public.get_leaderboard(text, text, int),
  public.is_friend(uuid)
to authenticated;

-- Nothing here is callable by a signed-out visitor.
revoke all on function public.gen_friend_code() from anon, authenticated;

-- ============================================================================
-- 6. SCHEDULED JOBS
--
-- If this section errors, enable pg_cron first (Integrations -> Cron, or
-- Database -> Extensions) and re-run just this part.
-- ============================================================================

-- Daily snapshot at 05:00 UTC. Without this the weekly and monthly boards
-- have no baseline and read as zero.
select cron.schedule('daily-snapshot', '0 5 * * *', $job$
  insert into public.stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
  select device_id, current_date, total_cycles, total_seconds from public.device_stats
  on conflict (device_id, captured_on) do nothing;
$job$);

-- Weekly cleanup of anonymous accounts nobody came back to.
-- NOTE: keyed on last_sign_in_at, NOT created_at. Supabase's own documentation
-- uses created_at, which would delete your most loyal long-term users.
select cron.schedule('cleanup-anon', '0 6 * * 0', $job$
  delete from auth.users
  where is_anonymous is true
    and last_sign_in_at < now() - interval '90 days';
$job$);

-- Keep the snapshot table from growing forever.
select cron.schedule('prune-snapshots', '30 6 * * 0', $job$
  delete from public.stat_snapshots where captured_on < current_date - 400;
$job$);

-- ============================================================================
-- 7. STARTER BLOCKLIST
-- Add to this freely. It is checked when someone requests a display name.
-- ============================================================================

insert into public.blocked_names (pattern) values
  ('admin'), ('administrator'), ('mod'), ('moderator'), ('staff'), ('support'),
  ('skrunk'), ('skrunktech'), ('drdabber'), ('dr dabber'), ('official'),
  ('system'), ('null'), ('undefined'), ('anonymous')
on conflict do nothing;

-- ============================================================================
-- Done. Check the Table Editor: you should see 7 new tables, each showing
-- "RLS enabled".
-- ============================================================================
