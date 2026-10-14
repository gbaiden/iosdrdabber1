-- PHASE 1 — part 34 (daily API limit). Run after part 33.
--
-- The free plan's edge function calls (500,000 a month) are shared by every
-- user, so each account gets 500 rig-api calls a day: commands and
-- GET /v1/state together. Resets at midnight UTC. Reads through
-- remote_read_state (part 33) don't count; they never touch the function.
--
-- remote_count_call() bumps today's count and returns it, in one statement,
-- so two calls at once can't both slip under the limit. Only the edge
-- function (service role) can call it.

create table if not exists public.remote_usage (
  user_id uuid not null references public.profiles(id) on delete cascade,
  day     date not null default (now() at time zone 'utc')::date,
  calls   int  not null default 0,
  primary key (user_id, day)
);

alter table public.remote_usage enable row level security;
-- Owners can see their own counts (nothing in the app reads it yet).
drop policy if exists remote_usage_select on public.remote_usage;
create policy remote_usage_select on public.remote_usage for select using (user_id = auth.uid());
revoke all on public.remote_usage from anon, authenticated;
grant select on public.remote_usage to authenticated;
grant all on public.remote_usage to service_role;

create or replace function public.remote_count_call(p_user uuid)
returns int language sql security definer set search_path = public as $$
  insert into remote_usage (user_id, day, calls)
  values (p_user, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update set calls = remote_usage.calls + 1
  returning calls;
$$;

revoke all on function public.remote_count_call(uuid) from public, anon, authenticated;
grant execute on function public.remote_count_call(uuid) to service_role;

-- Yesterday's counts are no use to anyone. Skipped where pg_cron isn't on.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'prune-remote-usage') then
      perform cron.unschedule('prune-remote-usage');
    end if;
    perform cron.schedule('prune-remote-usage', '20 0 * * *',
      $job$ delete from public.remote_usage where day < (now() at time zone 'utc')::date - 1; $job$);
  end if;
end $$;
