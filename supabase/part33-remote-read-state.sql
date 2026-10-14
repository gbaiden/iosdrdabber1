-- PHASE 1 — part 33 (cheap state reads). Run after part 32.
--
-- Reading the rig's state through the rig-api edge function costs one
-- function call per read, and the free plan has 500,000 of those a month.
-- An overlay reading every second would burn through that in about 135
-- hours of streaming.
--
-- Database calls aren't counted per request, so this does the same read
-- in SQL: hand it an API key, get back exactly what GET /v1/state returns.
-- Any key level can read (read, settings or fire), same as the API.
--
-- Callable with the public anon key, since the API key IS the password.
-- Keys are skr_ + 32 random characters (about 187 bits), so guessing one
-- isn't a thing, and only a hash is ever stored or compared.
--
-- Commands still go through the edge function; there are only a few of
-- those per session.

create extension if not exists pgcrypto with schema extensions;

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
  online := st.user_id is not null and st.enabled and st.updated_at > now() - interval '10 seconds';

  return jsonb_build_object(
    'online', coalesce(online, false),
    'remote_enabled', coalesce(st.enabled, false),
    'updated_at', st.updated_at,
    'state', case when online then st.state else null end
  );
end $$;

revoke all on function public.remote_read_state(text) from public;
grant execute on function public.remote_read_state(text) to anon, authenticated;
