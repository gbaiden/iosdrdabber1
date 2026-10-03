-- Name approval queue. Paste these into the Supabase SQL editor as needed.
-- You are the only one who can run these: users cannot write display_name
-- directly (part 7 revoked the column grant), so approval can't be bypassed.

-- ---------------------------------------------------------------- 1. QUEUE
-- What is waiting on you. Bookmark this one.
select nr.user_id,
       nr.requested_name,
       nr.created_at,
       'Anonymous #' || p.anon_number as currently_shows_as
  from name_requests nr
  join profiles p on p.id = nr.user_id
 where nr.status = 'pending'
 order by nr.created_at;

-- -------------------------------------------------------------- 2. APPROVE
-- Matching on requested_name as well as user_id is deliberate. Someone can
-- replace their pending request while you have the queue open, and without
-- this you would approve a name you never actually read. If it affects 0 rows,
-- the name changed underneath you — re-run the queue.
update name_requests
   set status = 'approved'
 where user_id = 'PASTE-USER-ID'
   and requested_name = 'PASTE-THE-EXACT-NAME';

-- --------------------------------------------------------------- 3. REJECT
-- The reason is shown to them in the app, so write something useful.
update name_requests
   set status = 'rejected',
       reject_reason = 'Too close to an official name'
 where user_id = 'PASTE-USER-ID';

-- ------------------------------------------------------------- 4. BLOCKLIST
-- Exact match, case-insensitive. Checked when someone submits.
insert into public.blocked_names (pattern) values ('somename')
on conflict do nothing;

-- -------------------------------------------------------------- 5. UNDO/FIX
-- Take an approved name back off someone.
update profiles set display_name = null where id = 'PASTE-USER-ID';

-- Everyone who currently has an approved name.
select p.id, p.display_name, p.anon_number
  from profiles p
 where p.display_name is not null
 order by p.display_name;
