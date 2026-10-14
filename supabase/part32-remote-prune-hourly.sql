-- PHASE 1 — part 32. Run after part 31.
--
-- Remote commands only need to stick around long enough to see whether one
-- worked. Part 31 kept them 14 days, pruned once a day. This switches the
-- job to every hour, keeping only the last hour.

do $$
begin
  if exists (select 1 from cron.job where jobname = 'prune-remote-commands') then
    perform cron.unschedule('prune-remote-commands');
  end if;
end $$;

select cron.schedule(
  'prune-remote-commands',
  '7 * * * *',
  $job$ delete from public.remote_commands where created_at < now() - interval '1 hour'; $job$
);

-- Clear out what's already older than an hour.
delete from public.remote_commands where created_at < now() - interval '1 hour';
