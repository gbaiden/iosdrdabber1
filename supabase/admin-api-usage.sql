-- Who's using the remote API the most. Run these in the Supabase SQL editor
-- (owner, bypasses RLS). Accounts are anonymous, so they show as their
-- display_name or "Anonymous #<n>", plus friend_code to match the admin panel.
--
-- NOTE: remote_month only starts filling once part40 is deployed and cloud
-- reads happen, so it's empty until then.

-- 1) Top cloud READ users this month (the egress that matters).
--    bytes billed per served remote_read_state; cap is 200 MB/account/month.
select
  coalesce(p.display_name::text, 'Anonymous #' || p.anon_number) as account,
  p.friend_code,
  round(m.bytes / 1048576.0, 1)                       as mb_this_month,
  round(100.0 * m.bytes / (200 * 1048576.0))::int     as pct_of_cap,
  m.reads                                             as reads_this_month
from remote_month m
join profiles p on p.id = m.user_id
where m.month = date_trunc('month', now() at time zone 'utc')::date
order by m.bytes desc
limit 50;

-- 2) Edge API calls TODAY (commands + GET /v1/state, counted against the
--    500/day cap) and today's cloud reads. remote_usage is pruned to
--    today+yesterday, so this is a "right now" view, not history.
select
  coalesce(p.display_name::text, 'Anonymous #' || p.anon_number) as account,
  p.friend_code,
  u.calls as api_calls_today,
  u.reads as cloud_reads_today
from remote_usage u
join profiles p on p.id = u.user_id
where u.day = (now() at time zone 'utc')::date
order by u.calls desc nulls last, u.reads desc nulls last
limit 50;

-- 3) Whole-org total this month, to compare against the 5 GB free-plan egress.
select
  round(sum(m.bytes) / 1048576.0, 1) as total_mb_cloud_reads_this_month,
  count(*)                           as accounts_reading,
  sum(m.reads)                       as total_reads
from remote_month m
where m.month = date_trunc('month', now() at time zone 'utc')::date;

-- 4) Keys and when each was last used (who has active keys at all).
select
  coalesce(p.display_name::text, 'Anonymous #' || p.anon_number) as account,
  p.friend_code,
  k.name  as key_name,
  k.scope,
  k.last_used_at,
  k.revoked_at
from remote_api_keys k
join profiles p on p.id = k.user_id
order by k.last_used_at desc nulls last
limit 100;
