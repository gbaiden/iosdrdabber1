-- PHASE 1 — part 17 (fix account creation). Run after part 16.
--
-- Part 16 revoked EXECUTE on gen_friend_code from public without re-granting
-- it, which broke sign-up: friend_code used it as a COLUMN DEFAULT, and a
-- column default is evaluated as the inserting user, so `authenticated` needed
-- EXECUTE on it after all.
--
-- Granting it back would work but would also put a code generator back on the
-- public API for no reason. A BEFORE INSERT trigger is the right home: trigger
-- functions are fired by the system rather than called by the user, so nobody
-- needs EXECUTE on anything, and the generator stays off the API entirely.

alter table public.profiles alter column friend_code drop default;

create or replace function public.set_friend_code()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  candidate text;
begin
  if new.friend_code is not null and new.friend_code <> '' then
    return new;
  end if;

  -- 31^8 is about 850 billion, so a collision is not a real scenario, but a
  -- few retries cost nothing and beat failing someone's sign-up over one.
  for i in 1..5 loop
    candidate := gen_friend_code();
    if not exists (select 1 from profiles where friend_code = candidate) then
      new.friend_code := candidate;
      return new;
    end if;
  end loop;

  raise exception 'could not allocate a friend code';
end $$;

drop trigger if exists trg_set_friend_code on public.profiles;
create trigger trg_set_friend_code
  before insert on public.profiles
  for each row execute function public.set_friend_code();

-- Neither of these is ever called directly. The trigger fires them.
revoke execute on function public.set_friend_code() from public, anon, authenticated;
revoke execute on function public.gen_friend_code() from public, anon, authenticated;

-- Verify: should give a fresh 8-character code and then clean up after itself.
--   begin;
--   insert into profiles (id) values (gen_random_uuid()) returning friend_code;
--   rollback;
