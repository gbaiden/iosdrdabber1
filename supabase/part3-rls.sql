-- PHASE 1 — part 3 of 6 (3-rls). Run in order.

alter table public.profiles       enable row level security;
alter table public.devices        enable row level security;
alter table public.device_stats   enable row level security;
alter table public.stat_snapshots enable row level security;
alter table public.friendships    enable row level security;
alter table public.name_requests  enable row level security;
alter table public.blocked_names  enable row level security;

create or replace function public.is_friend(target uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from friendships
    where user_id = auth.uid() and friend_id = target and status = 'accepted'
  );
$$;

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

drop policy if exists stat_snapshots_select on public.stat_snapshots;
create policy stat_snapshots_select on public.stat_snapshots for select
  using (exists (
    select 1 from devices d where d.id = stat_snapshots.device_id and d.user_id = auth.uid()
  ));

drop policy if exists friendships_select on public.friendships;
create policy friendships_select on public.friendships for select
  using (user_id = auth.uid() or friend_id = auth.uid());

drop policy if exists friendships_delete on public.friendships;
create policy friendships_delete on public.friendships for delete
  using (user_id = auth.uid() or friend_id = auth.uid());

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

drop policy if exists blocked_names_select on public.blocked_names;
create policy blocked_names_select on public.blocked_names for select using (true);
