-- PHASE 1 — part 4 of 6 (4-grants-rpc). Run in order.

grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on
  public.profiles, public.devices, public.device_stats, public.friendships,
  public.name_requests
to authenticated;

grant select on public.stat_snapshots, public.blocked_names to authenticated;
grant usage, select on all sequences in schema public to authenticated;

create or replace function public.request_friend(p_code text)
returns table (friend_id uuid, name text)
language plpgsql security definer set search_path = public as $$
declare
  target uuid;
begin
  select id into target from profiles
   where friend_code = upper(trim(p_code));

  if target is null       then raise exception 'no such friend code'; end if;
  if target = auth.uid()  then raise exception 'that is your own code'; end if;

  if exists (select 1 from friendships
              where user_id = auth.uid() and friendships.friend_id = target) then
    raise exception 'already requested or already friends';
  end if;

  if exists (select 1 from friendships
              where user_id = target and friendships.friend_id = auth.uid()
                and status = 'pending') then
    update friendships set status = 'accepted'
      where user_id = target and friendships.friend_id = auth.uid();
    insert into friendships (user_id, friend_id, status)
      values (auth.uid(), target, 'accepted');
  else
    insert into friendships (user_id, friend_id, status)
      values (auth.uid(), target, 'pending');
  end if;

  return query
    select p.id, coalesce(p.display_name::text, 'Anonymous #' || p.anon_number)
      from profiles p where p.id = target;
end $$;

create or replace function public.accept_friend(p_requester uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from friendships
                  where user_id = p_requester and friend_id = auth.uid()
                    and status = 'pending') then
    raise exception 'no pending request from that user';
  end if;

  update friendships set status = 'accepted'
    where user_id = p_requester and friend_id = auth.uid();

  insert into friendships (user_id, friend_id, status)
    values (auth.uid(), p_requester, 'accepted')
    on conflict (user_id, friend_id) do update set status = 'accepted';
end $$;
