-- PHASE 1 — part 11 (friends list + name approval). Run after part 10.

-- ---------------------------------------------------------------- friends

-- One call for the whole friends screen. Accepted friendships have two rows
-- (A,B) and (B,A), so the outgoing half returns each friend exactly once;
-- the incoming half only surfaces requests you have not answered yet.
create or replace function public.list_friends()
returns table (other_id uuid, name text, status text, direction text)
language sql stable security definer set search_path = public as $$
  select f.friend_id,
         coalesce(p.display_name::text, 'Anonymous #' || p.anon_number),
         f.status,
         'outgoing'::text
    from friendships f
    join profiles p on p.id = f.friend_id
   where f.user_id = auth.uid()

  union all

  select f.user_id,
         coalesce(p.display_name::text, 'Anonymous #' || p.anon_number),
         f.status,
         'incoming'::text
    from friendships f
    join profiles p on p.id = f.user_id
   where f.friend_id = auth.uid()
     and f.status = 'pending';
$$;

-- Removes both directions at once. Doing this from the client would need two
-- deletes with no transaction around them, which can leave a half-friendship.
create or replace function public.unfriend(p_other uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from friendships
   where (user_id = auth.uid() and friend_id = p_other)
      or (user_id = p_other and friend_id = auth.uid());
end $$;

-- ---------------------------------------------------------- name requests

-- Runs when a user submits. Approval sets status directly and skips all of
-- this, which is deliberate: you are the real filter, these are just the
-- checks worth doing before a request ever reaches you.
create or replace function public.validate_name_request()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  n text := btrim(new.requested_name::text);
begin
  if new.status <> 'pending' then return new; end if;

  if length(n) < 3 or length(n) > 20 then
    raise exception 'Names are 3 to 20 characters.';
  end if;
  if n !~ '^[A-Za-z0-9 ._-]+$' then
    raise exception 'Letters, numbers, spaces and . _ - only.';
  end if;
  if n ~ '  ' then
    raise exception 'No double spaces.';
  end if;

  -- Exact match, not substring: "mod" as a substring would block "Modest"
  -- and "admin" would block "Badminton". Your review catches the rest.
  if exists (select 1 from blocked_names b where b.pattern = n::citext) then
    raise exception 'That name is not available.';
  end if;

  if exists (
    select 1 from profiles
     where display_name = n::citext and id <> new.user_id
  ) then
    raise exception 'That name is taken.';
  end if;

  new.requested_name := n::citext;
  new.reviewed_at := null;
  new.reject_reason := null;
  return new;
end $$;

-- Copies an approved name onto the profile. This is the ONLY way
-- profiles.display_name is ever written — the column grant in part 7 stops
-- users setting it directly, so approval cannot be skipped.
create or replace function public.apply_approved_name()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    update profiles set display_name = new.requested_name where id = new.user_id;
    new.reviewed_at := now();
  elsif new.status = 'rejected' and old.status is distinct from 'rejected' then
    new.reviewed_at := now();
  end if;
  return new;
end $$;

-- Trigger names decide firing order (alphabetical). apply_ runs first and
-- validate_ returns early on a non-pending status, so approving never
-- re-validates a name you already looked at.
drop trigger if exists trg_apply_approved_name on public.name_requests;
create trigger trg_apply_approved_name
  before update on public.name_requests
  for each row execute function public.apply_approved_name();

drop trigger if exists trg_validate_name_request on public.name_requests;
create trigger trg_validate_name_request
  before insert or update on public.name_requests
  for each row execute function public.validate_name_request();

grant execute on function
  public.list_friends(),
  public.unfriend(uuid)
to authenticated;
