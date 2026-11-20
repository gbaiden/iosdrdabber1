-- PHASE 3 — part 39 (generous read backstop). Run after part 38.
--
-- With push, a well-behaved reader barely reads: it subscribes to the channel
-- and only polls as a backstop when the push goes quiet. This caps a
-- MISBEHAVING reader (an old overlay still polling every second, a script
-- hammering the endpoint) so one can't run up the shared egress.
--
-- The limit is deliberately generous: normal use, even several overlays all in
-- fallback at once, is nowhere near 50k reads/day. Only sustained abuse hits it,
-- and it resets at midnight UTC. It only limits the POLLING path: a capped
-- reader still gets live state over the broadcast channel, so push keeps working.
--
-- Counting adds one small write per served read, which is nothing now that reads
-- are rare, and is itself bounded: once over the limit a reader is refused
-- before any write.

-- remote_usage is created by part34. Recreate it if missing so part39 can run
-- standalone and in any order (no-op when part34 already made it). Keep the
-- schema identical to part34 so the two never disagree.
create table if not exists public.remote_usage (
  user_id uuid not null references public.profiles(id) on delete cascade,
  day     date not null default (now() at time zone 'utc')::date,
  calls   int  not null default 0,
  primary key (user_id, day)
);
alter table public.remote_usage enable row level security;
drop policy if exists remote_usage_select on public.remote_usage;
create policy remote_usage_select on public.remote_usage for select using (user_id = auth.uid());
revoke all on public.remote_usage from anon, authenticated;
grant select on public.remote_usage to authenticated;
grant all on public.remote_usage to service_role;

alter table public.remote_usage add column if not exists reads int not null default 0;

create or replace function public.remote_read_state(p_key text)
returns jsonb language plpgsql security definer
set search_path = public, extensions as $$
declare
  k     remote_api_keys;
  st    remote_state;
  online boolean;
  rd    int;
  today date := (now() at time zone 'utc')::date;
begin
  if p_key is null or p_key !~ '^skr_[A-Za-z0-9]{20,64}$' then
    raise exception 'bad key' using errcode = '28000';
  end if;

  select * into k from remote_api_keys
   where key_hash = encode(digest(p_key, 'sha256'), 'hex') and revoked_at is null;
  if k.id is null then
    raise exception 'bad key' using errcode = '28000';
  end if;

  -- Generous daily read backstop. Check before writing, so a capped reader is
  -- refused without adding a write.
  select coalesce(reads, 0) into rd from remote_usage where user_id = k.user_id and day = today;
  if rd >= 50000 then
    raise exception 'daily read limit reached, slow down' using errcode = '53400';
  end if;
  insert into remote_usage (user_id, day, reads) values (k.user_id, today, 1)
    on conflict (user_id, day) do update set reads = remote_usage.reads + 1;

  -- "Last used" only needs to be roughly right; don't write every second.
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update remote_api_keys set last_used_at = now() where id = k.id;
  end if;

  select * into st from remote_state where user_id = k.user_id;
  online := st.user_id is not null and st.enabled and st.updated_at > now() - interval '45 seconds';

  return jsonb_build_object(
    'online', coalesce(online, false),
    'remote_enabled', coalesce(st.enabled, false),
    'updated_at', st.updated_at,
    'state', case when online then st.state else null end
  );
end $$;

revoke all on function public.remote_read_state(text) from public;
grant execute on function public.remote_read_state(text) to anon, authenticated;
