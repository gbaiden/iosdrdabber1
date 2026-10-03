-- PHASE 1 — part 26a (merged rigs: the link). Run after part 25.
-- Run 26a, 26b, 26c, 26d in order, each on its own. Each is safe to re-run.
-- What the whole of part 26 does is explained in part26-merged-rigs.sql.

-- ------------------------------------------------------------ 1. the link
alter table public.devices
  add column if not exists merged_into uuid references public.devices(id) on delete set null;
create index if not exists devices_merged_into_idx on public.devices (merged_into)
  where merged_into is not null;

grant select (merged_into) on public.devices to authenticated;

-- Same owner, not itself, one level only (no chains).
create or replace function public.check_merged_into()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.merged_into is null then return new; end if;
  if new.merged_into = new.id then
    raise exception 'a rig cannot be merged into itself';
  end if;
  if not exists (select 1 from devices t
                  where t.id = new.merged_into and t.user_id = new.user_id) then
    raise exception 'merged_into must be another rig on the same account';
  end if;
  if exists (select 1 from devices t where t.id = new.merged_into and t.merged_into is not null) then
    raise exception 'cannot merge into a rig that is itself merged into another';
  end if;
  if exists (select 1 from devices c where c.merged_into = new.id) then
    raise exception 'this rig has rigs merged into it, so it cannot be merged itself';
  end if;
  return new;
end $$;

drop trigger if exists trg_check_merged_into on public.devices;
create trigger trg_check_merged_into
  before insert or update of merged_into on public.devices
  for each row execute function public.check_merged_into();

revoke execute on function public.check_merged_into() from public, anon, authenticated;
