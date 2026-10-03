-- PHASE 1 — part 9 (account deletion). Run after part 8.
--
-- A client can never delete its own auth.users row; that needs elevated
-- rights. This runs as the function owner, so the delete button actually
-- deletes instead of just hiding the account.
--
-- Every social table cascades off auth.users, so this one statement clears
-- the profile, devices, stats, snapshots, friendships and name request too.

create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  delete from auth.users where id = auth.uid();
end $$;

grant execute on function public.delete_my_account() to authenticated;
