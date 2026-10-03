-- PHASE 1 — part 7. Friend-code-only friending. Run after parts 1-6.
-- Replaces the request/accept flow with instant mutual add.

alter table public.profiles
  add column if not exists accepting_friends boolean not null default true;

drop function if exists public.request_friend(text);
drop function if exists public.accept_friend(uuid);

create or replace function public.add_friend(p_code text)
returns table (friend_id uuid, name text)
language plpgsql security definer set search_path = public as $$
declare
  target uuid;
  open_to boolean;
begin
  select id, accepting_friends into target, open_to
    from profiles where friend_code = upper(trim(p_code));

  if target is null      then raise exception 'no such friend code'; end if;
  if target = auth.uid() then raise exception 'that is your own code'; end if;
  if not open_to         then raise exception 'that user is not accepting new friends'; end if;

  insert into friendships (user_id, friend_id, status)
    values (auth.uid(), target, 'accepted')
    on conflict (user_id, friend_id) do update set status = 'accepted';

  insert into friendships (user_id, friend_id, status)
    values (target, auth.uid(), 'accepted')
    on conflict (user_id, friend_id) do update set status = 'accepted';

  return query
    select p.id, coalesce(p.display_name::text, 'Anonymous #' || p.anon_number)
      from profiles p where p.id = target;
end $$;

create or replace function public.remove_friend(p_friend uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from friendships
   where (user_id = auth.uid() and friend_id = p_friend)
      or (user_id = p_friend  and friend_id = auth.uid());
end $$;

create or replace function public.regenerate_friend_code()
returns text language plpgsql security definer set search_path = public as $$
declare new_code text;
begin
  loop
    new_code := public.gen_friend_code();
    exit when not exists (select 1 from profiles where friend_code = new_code);
  end loop;
  update profiles set friend_code = new_code where id = auth.uid();
  return new_code;
end $$;

grant execute on function
  public.add_friend(text),
  public.remove_friend(uuid),
  public.regenerate_friend_code()
to authenticated;
