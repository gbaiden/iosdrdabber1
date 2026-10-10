-- PHASE 1 — part 2 of 6 (2-guard). Run in order.

create or replace function public.guard_monotonic_stats()
returns trigger language plpgsql as $$
begin
  if new.total_cycles  < old.total_cycles  then new.total_cycles  := old.total_cycles;  end if;
  if new.most_in_day   < old.most_in_day   then new.most_in_day   := old.most_in_day;   end if;
  if new.charge_cycles < old.charge_cycles then new.charge_cycles := old.charge_cycles; end if;
  if new.total_seconds < old.total_seconds then new.total_seconds := old.total_seconds; end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_guard_monotonic_stats on public.device_stats;
create trigger trg_guard_monotonic_stats
  before update on public.device_stats
  for each row execute function public.guard_monotonic_stats();

create or replace function public.reset_device_baseline(p_device_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from devices where id = p_device_id and user_id = auth.uid()
  ) then
    raise exception 'not your device';
  end if;
  delete from stat_snapshots where device_id = p_device_id;
  delete from device_stats   where device_id = p_device_id;
end $$;
