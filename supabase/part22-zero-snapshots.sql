-- PHASE 1 — part 22 (drop zero-session snapshots). Run after part 21.
--
-- Weekly and monthly are deltas against a daily snapshot, so whatever the
-- snapshot says is the start of the window. A snapshot that says zero sessions
-- therefore means "everything this rig has ever done happened this week", and
-- the whole lifetime odometer lands on the weekly board.
--
-- Seen on the board: one rig snapshotted 0 cycles / 22874 seconds on the 17th
-- and again on the 18th, then 530 / 23487 on the 19th. Nothing predated the
-- cutoff, so part 20 measured from the oldest snapshot it had, the zero, and
-- put 530 on the weekly board.
--
-- The zero is not a real reading. The rig sends its counters as two separate
-- notifications — a2 0x13 carries cycles, a2 0x0b carries total seconds — and
-- the app publishes what it has. On a connect where the cycles packet never
-- arrived, or arrived reading zero (which the firmware does, same as the 0%
-- battery readings), what gets stored is real seconds beside zero cycles.
-- Sessions and seconds go together; one without the other is a half-read.
--
-- Fixed here rather than in the app on purpose: the APKs already installed
-- keep publishing half-reads whatever a new build does, so this is the one
-- place that covers every client.
--
-- Four steps: clear the garbage, give everyone a baseline right now so nobody
-- waits for tomorrow's job, keep a baseline arriving on the first good sync of
-- each day, and stop the daily job storing zeros.

-- 1. -----------------------------------------------------------------------
-- The garbage that is already stored. A rig loses its window history here,
-- which is the point: the next snapshot starts it over from a real number.
delete from public.stat_snapshots where coalesce(total_cycles, 0) = 0;

-- 2. -----------------------------------------------------------------------
-- A baseline for everyone, now. Deleting above leaves a rig with no snapshot
-- at all, and with nothing to measure from, weekly reads zero AND today's dabs
-- fall into the gap: come 05:00 tomorrow they would already be behind the new
-- baseline and never counted. This is the daily job run once, by hand, so the
-- window starts from this moment instead.
--
-- Rigs that already have a snapshot for today keep it (on conflict do
-- nothing), and a rig still mid-half-read is skipped exactly as below.
insert into public.stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
select device_id, current_date, total_cycles, total_seconds
  from public.device_stats
 where total_cycles > 0
on conflict (device_id, captured_on) do nothing;

-- 3. -----------------------------------------------------------------------
-- From here on, a rig's baseline lands on its first good sync of the day
-- rather than at 05:00 UTC. That is what makes a first sync count straight
-- away: connect, sync, and the window starts there instead of tomorrow.
--
-- security definer because the client role may only read this table; writing
-- snapshots was never theirs to do. Fires on update too, so a rig that was
-- publishing zeros gets its baseline the moment its counters read properly.
create or replace function public.snapshot_current_stats()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.total_cycles, 0) > 0 then
    insert into stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
    values (new.device_id, current_date, new.total_cycles, new.total_seconds)
    on conflict (device_id, captured_on) do nothing;
  end if;
  return new;
end $$;

-- Runs after the monotonic guard, so it stores the clamped numbers.
drop trigger if exists trg_snapshot_current_stats on public.device_stats;
create trigger trg_snapshot_current_stats
  after insert or update on public.device_stats
  for each row execute function public.snapshot_current_stats();

-- Part 16's rule: a trigger function is not an API.
revoke execute on function public.snapshot_current_stats()
  from public, anon, authenticated;

-- 4. -----------------------------------------------------------------------
-- And stop the daily job collecting them. A rig mid-half-read is skipped for
-- the day and lands in the next run once its counters read properly, which is
-- any reconnect or a press of Update my stats and profiles.
--
-- unschedule by jobid rather than by name: passing a name that isn't there
-- raises, and this file should be safe to run twice.
select cron.unschedule(jobid) from cron.job where jobname = 'daily-snapshot';

select cron.schedule('daily-snapshot', '0 5 * * *', $job$
  insert into public.stat_snapshots (device_id, captured_on, total_cycles, total_seconds)
  select device_id, current_date, total_cycles, total_seconds
    from public.device_stats
   where total_cycles > 0
  on conflict (device_id, captured_on) do nothing;
$job$);

-- Verify:
--   select jobname, schedule, active from cron.job order by jobname;
--   select count(*) from public.stat_snapshots where coalesce(total_cycles, 0) = 0;
--   select count(*) from public.stat_snapshots where captured_on = current_date;
-- Expect the job listed once, zero garbage rows, and a row today for every rig
-- that has ever reported a session.
