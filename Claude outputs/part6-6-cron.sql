-- PHASE 1 — part 6 of 6 (6-cron). Run in order.

select cron.schedule('daily-snapshot', '0 5 * * *', $job$
  insert into public.stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
  select device_id, current_date, total_cycles, total_seconds from public.device_stats
  on conflict (device_id, captured_on) do nothing;
$job$);

select cron.schedule('cleanup-anon', '0 6 * * 0', $job$
  delete from auth.users
  where is_anonymous is true
    and last_sign_in_at < now() - interval '90 days';
$job$);

select cron.schedule('prune-snapshots', '30 6 * * 0', $job$
  delete from public.stat_snapshots where captured_on < current_date - 400;
$job$);

insert into public.blocked_names (pattern) values
  ('admin'), ('administrator'), ('mod'), ('moderator'), ('staff'), ('support'),
  ('skrunk'), ('skrunktech'), ('drdabber'), ('dr dabber'), ('official'),
  ('system'), ('null'), ('undefined'), ('anonymous')
on conflict do nothing;
