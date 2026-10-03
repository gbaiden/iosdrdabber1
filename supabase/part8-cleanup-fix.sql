-- PHASE 1 — part 8 (cleanup fix). Run after part 7.
--
-- Accounts are created by signUp() with a synthetic address on a domain you
-- own, not by anonymous sign-in, so is_anonymous is always false and the
-- original cleanup job would never match a single row.
--
-- Reason for the change: promoting an anonymous user to permanent needs the
-- email and password set in two separate calls, and has a history of forcing
-- email verification even with confirmations off. Signing up directly skips
-- that whole failure mode.

select cron.unschedule('cleanup-anon');

select cron.schedule('cleanup-abandoned', '0 6 * * 0', $job$
  delete from auth.users
  where email like '%@anon.skrunk.org'
    and last_sign_in_at < now() - interval '90 days';
$job$);

-- Check it took:
--   select jobname, schedule, active from cron.job order by jobname;
-- Expect: cleanup-abandoned, daily-snapshot, prune-snapshots
