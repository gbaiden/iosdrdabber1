-- PHASE 1 (push) — part 37 (wider online window). Run after part 36.
--
-- The app used to write rig state to remote_state every second. It now writes
-- only when the shown state changes, plus a heartbeat every ~20s (dirty flag in
-- src/remote/useRemoteControl.ts). That slashes writes (log ingestion), but an
-- idle rig's row can now be up to a heartbeat old, and part 33's 10s "online"
-- window would flap it offline between beats.
--
-- Widen the window to 45s so the heartbeat keeps a connected-but-idle rig
-- online with margin. The only visible trade-off: a rig that goes offline shows
-- online for up to ~45s afterward, which is fine for overlays. Everything else
-- is identical to part 33.

create or replace function public.remote_read_state(p_key text)
returns jsonb language plpgsql security definer
set search_path = public, extensions as $$
declare
  k  remote_api_keys;
  st remote_state;
  online boolean;
begin
  if p_key is null or p_key !~ '^skr_[A-Za-z0-9]{20,64}$' then
    raise exception 'bad key' using errcode = '28000';
  end if;

  select * into k from remote_api_keys
   where key_hash = encode(digest(p_key, 'sha256'), 'hex') and revoked_at is null;
  if k.id is null then
    raise exception 'bad key' using errcode = '28000';
  end if;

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
