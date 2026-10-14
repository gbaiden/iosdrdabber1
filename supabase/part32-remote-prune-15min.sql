-- PHASE 1 — part 32. Run after part 31.
--
-- Remote commands only need to stick around long enough to see whether one
-- worked. This runs the prune every 15 minutes and keeps only the last 15
-- minutes. Safe to run again: it replaces the job each time.

do $$
begin
  if exists (select 1 from cron.job where jobname = 'prune-remote-commands') then
    perform cron.unschedule('prune-remote-commands');
  end if;
end $$;

select cron.schedule(
  'prune-remote-commands',
  '*/15 * * * *',
  $job$ delete from public.remote_commands where created_at < now() - interval '15 minutes'; $job$
);

-- Clear out what's already older than an hour.
delete from public.remote_commands where created_at < now() - interval '15 minutes';
