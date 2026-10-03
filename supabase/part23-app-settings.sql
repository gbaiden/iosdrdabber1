-- PHASE 1 — part 23 (app settings on the account).
-- Run after part 22. Client-independent in one direction only: the client that
-- goes with it selects profiles.sync_app_settings, so run this BEFORE deploying
-- that build or the Social tab fails with 42703. The other order is safe — the
-- build that is live now never touches either the column or the table.
--
-- The social backend already knows who someone is across phones, so it can also
-- carry the handful of settings that belong to the APP rather than to a rig:
-- auto connect, the low power warning and its percentage, Advanced Stealth, and
-- the small "you have seen this" flags. All of it lives in localStorage today,
-- which means clearing site data, reinstalling the APK, or moving to a second
-- phone loses it.
--
-- Deliberately NOT in here: anything read off a rig or written to one. Profile
-- temps, hold times, curves and names are per-rig and already have their own
-- homes (devices.share_code, device_profile_names). One row per ACCOUNT, not
-- per device, because none of these settings mean anything rig-side.
--
-- This is the first table the app writes for its own convenience rather than to
-- show anyone else anything, so it is the first one that is owner-only from the
-- start: no RPC reads it, no friend sees it, and nothing here ever reaches a
-- leaderboard.

-- ------------------------------------------------------- 1. the table
-- Every setting column is nullable and there is no default, which is the point:
-- null means "this account has never said", and the client leaves whatever is
-- already on the phone alone. A default would make a brand new row look like a
-- deliberate choice and flatten a phone's real settings on first pull.
--
-- skrunkle_shown is text rather than boolean because the app stores the ANSWER
-- ('yes' / 'no'), not just the fact that it asked.
create table if not exists public.app_settings (
  user_id                uuid primary key references public.profiles(id) on delete cascade,
  auto_connect           boolean,
  low_battery_enabled    boolean,
  low_battery_threshold  smallint check (low_battery_threshold between 5 and 50),
  low_battery_dismissed  boolean,
  advanced_stealth       boolean,
  curve_collapsed        boolean,
  native_promo_dismissed boolean,
  skrunkle_shown         text check (skrunkle_shown in ('yes', 'no')),
  updated_at             timestamptz not null default now()
);

alter table public.app_settings enable row level security;

-- Owner only, all four ways. Unlike devices, this never had a wider policy to
-- walk back (see part 21) — it starts closed.
drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings for select
  using (user_id = auth.uid());

drop policy if exists app_settings_insert on public.app_settings;
create policy app_settings_insert on public.app_settings for insert
  with check (user_id = auth.uid());

drop policy if exists app_settings_update on public.app_settings;
create policy app_settings_update on public.app_settings for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Delete is granted because turning the switch off removes the row. A privacy
-- switch that leaves the data sitting there is not a privacy switch.
drop policy if exists app_settings_delete on public.app_settings;
create policy app_settings_delete on public.app_settings for delete
  using (user_id = auth.uid());

-- ------------------------------------------------- 2. the column grants
-- Supabase grants every new table to anon and authenticated by default. Take it
-- all back and grant the settings columns only: updated_at is the trigger's,
-- and a client that could write it could backdate its own row.
revoke all on public.app_settings from public, anon, authenticated;

grant select on public.app_settings to authenticated;
grant delete on public.app_settings to authenticated;

grant insert (user_id, auto_connect, low_battery_enabled, low_battery_threshold,
              low_battery_dismissed, advanced_stealth, curve_collapsed,
              native_promo_dismissed, skrunkle_shown)
  on public.app_settings to authenticated;

-- user_id is in the UPDATE list only because the client writes this row with
-- an upsert, and PostgREST puts every column of the payload into the ON
-- CONFLICT DO UPDATE SET clause, the conflict target included. Handing it out
-- costs nothing: app_settings_update checks user_id = auth.uid() on both sides,
-- so the one thing the grant would otherwise enable — moving your row onto
-- somebody else's account — is refused by the policy.
grant update (user_id, auto_connect, low_battery_enabled, low_battery_threshold,
              low_battery_dismissed, advanced_stealth, curve_collapsed,
              native_promo_dismissed, skrunkle_shown)
  on public.app_settings to authenticated;

-- ----------------------------------------------------- 3. updated_at
-- A trigger rather than a grant, so the stamp is the server's clock and not a
-- phone's. Part 16's rule: trigger functions stay off the API entirely.
create or replace function public.touch_app_settings()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;

revoke execute on function public.touch_app_settings() from public, anon, authenticated;

drop trigger if exists trg_touch_app_settings on public.app_settings;
create trigger trg_touch_app_settings
  before insert or update on public.app_settings
  for each row execute function public.touch_app_settings();

-- ------------------------------------------------- 4. the privacy switch
-- Defaults TRUE, which also backfills every account that already exists. Unlike
-- the other three switches this one exposes nothing to anyone — the row is
-- owner-only — so the default is about whether the convenience is on, and the
-- convenience is the whole feature. Nobody's settings change on the upgrade
-- either: an account with no row yet has nothing to pull, so the first thing
-- that happens is the phone pushing what it already has.
alter table public.profiles
  add column if not exists sync_app_settings boolean not null default true;

-- The whole set again, as in parts 19 and 21, so this file is the complete
-- picture of what a signed-in user may touch on their own profiles row.
revoke select, update on public.profiles from authenticated;

grant select (id, anon_number, display_name, show_on_global, publish_profiles,
              show_device_names, show_profile_names, sync_app_settings, created_at)
  on public.profiles to authenticated;

grant update (show_on_global, publish_profiles, show_device_names,
              show_profile_names, sync_app_settings)
  on public.profiles to authenticated;

-- Verify. All three should return zero rows.
--
-- Nothing of ours callable signed out (the extension filter is for citext):
--   select p.proname
--     from pg_proc p
--     join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public'
--      and has_function_privilege('anon', p.oid, 'EXECUTE')
--      and not exists (select 1 from pg_depend d
--                       where d.objid = p.oid and d.deptype = 'e');
--
-- Nothing granted to anon or PUBLIC on the new table:
--   select privilege_type
--     from information_schema.role_table_grants
--    where table_name = 'app_settings'
--      and grantee in ('anon', 'PUBLIC');
--
-- updated_at not writable by a client:
--   select privilege_type
--     from information_schema.column_privileges
--    where table_name = 'app_settings'
--      and column_name = 'updated_at'
--      and grantee = 'authenticated';
