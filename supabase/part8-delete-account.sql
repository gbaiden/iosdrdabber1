-- PHASE 2 — part 8 (account deletion). Run after parts 1-7.
--
-- Deleting the profiles row alone would leave the auth.users row behind, since
-- the foreign key cascades the other direction. This deletes the auth user,
-- which cascades down through profiles to devices, stats, snapshots,
-- friendships and the name request.
--
-- security definer is required: the client role cannot touch auth.users. It is
-- safe because the function only ever deletes auth.uid() — a caller has no way
-- to name anyone else.

create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  delete from auth.users where id = auth.uid();
end $$;

grant execute on function public.delete_my_account() to authenticated;
