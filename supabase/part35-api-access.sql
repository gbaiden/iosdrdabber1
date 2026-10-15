-- part35: paid API access through Buy Me a Coffee. Run after part31-34.
--
-- Making API keys now needs an unlock on the account. You get one by:
--   * buying the API Extra on buymeacoffee.com/skrunkle. The Extra asks for
--     your friend code; the bmc-webhook edge function checks BMC's signature
--     and hands the purchase to bmc_record() below, which matches the code
--     and unlocks that account.
--   * the admin panel granting it (API access tab).
--
-- A purchase whose code doesn't match anyone waits in bmc_purchases as
-- 'unmatched' until it's assigned in the admin panel.
--
-- Losing access (refund, or removed in the admin panel) deletes every live
-- key on the account straight away, so rig-api and remote_read_state stop
-- answering them with no changes to either.
--
-- Anyone who already has a live key when this runs keeps working: they're
-- given access with source 'existing'.
--
-- Safe to run again.

-- ------------------------------------------------------------------ access

create table if not exists public.api_access (
  user_id     uuid primary key references public.profiles(id) on delete cascade,
  source      text not null check (source in ('bmc', 'admin', 'existing')),
  purchase_id bigint,                 -- BMC payment id when source = 'bmc'
  note        text check (note is null or length(note) <= 200),
  granted_at  timestamptz not null default now()
);

alter table public.api_access enable row level security;

drop policy if exists api_access_select on public.api_access;
create policy api_access_select on public.api_access for select
  using (user_id = auth.uid());

-- The app can see whether its own account is unlocked. Nothing else.
revoke all on public.api_access from anon, authenticated;
grant select on public.api_access to authenticated;

-- ---------------------------------------------------------------- purchases

create table if not exists public.bmc_purchases (
  id              bigint primary key,   -- BMC's payment id (data.id)
  event_type      text not null,
  live_mode       boolean not null default true,
  status          text not null default 'unmatched'
                  check (status in ('matched', 'unmatched', 'refunded', 'test', 'other')),
  user_id         uuid references public.profiles(id) on delete set null,
  matched_by      text,                 -- 'friend code' or 'admin'
  supporter_name  text,
  supporter_email text,
  answers         text[] not null default '{}',
  note            text,
  extra_titles    text,
  amount          numeric,
  currency        text,
  raw             jsonb not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists bmc_purchases_status_idx on public.bmc_purchases (status, created_at desc);

-- Only the webhook (service_role) and the admin panel ever touch this.
alter table public.bmc_purchases enable row level security;
revoke all on public.bmc_purchases from anon, authenticated;

-- --------------------------------------------- losing access kills the keys

create or replace function public.api_access_gone()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update remote_api_keys set revoked_at = now()
   where user_id = old.user_id and revoked_at is null;
  return old;
end $$;

drop trigger if exists api_access_gone on public.api_access;
create trigger api_access_gone after delete on public.api_access
  for each row execute function public.api_access_gone();

-- ------------------------------------------------- making keys needs access

create or replace function public.remote_create_key(
  p_name text, p_scope text, p_hash text, p_hint text
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_id uuid;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from api_access where user_id = uid) then
    raise exception 'API access isn''t unlocked on this account yet.';
  end if;
  if (select count(*) from remote_api_keys where user_id = uid and revoked_at is null) >= 10 then
    raise exception 'You already have 10 keys. Delete one first.';
  end if;
  insert into remote_api_keys (user_id, name, key_hash, key_hint, scope)
  values (uid, btrim(p_name), lower(p_hash), p_hint, p_scope)
  returning id into new_id;
  return new_id;
end $$;

revoke all on function public.remote_create_key(text, text, text, text) from public, anon;
grant execute on function public.remote_create_key(text, text, text, text) to authenticated;

-- Keep whoever already has keys working.
insert into public.api_access (user_id, source, note)
select distinct user_id, 'existing', 'had keys before paid access'
  from public.remote_api_keys where revoked_at is null
on conflict (user_id) do nothing;

-- ----------------------------------------------------------- the matching

-- Friend codes are 8 characters from 23456789ABCDEFGHJKMNPQRSTUVWXYZ. People
-- type them with spaces, dashes, lower case, or inside a sentence ("my code
-- is hj4k-m7pq thx"). So: first any 8 character word on its own, then every
-- 8 character stretch of the answer with the spaces and dashes taken out.
-- With 30^8 possible codes a stray stretch of a sentence landing on someone
-- else's code isn't a real worry.
create or replace function public.bmc_find_code(p_texts text[])
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  t text;
  flat text;
  found uuid;
begin
  foreach t in array coalesce(p_texts, '{}') loop
    continue when t is null or btrim(t) = '';
    select p.id into found from profiles p
     where p.friend_code in (select x from regexp_split_to_table(upper(t), '[^A-Z0-9]+') x where length(x) = 8)
     limit 1;
    if found is not null then return found; end if;
    flat := regexp_replace(upper(t), '[^A-Z0-9]', '', 'g');
    if length(flat) between 8 and 400 then
      select p.id into found from profiles p
       where p.friend_code in (select substr(flat, i, 8) from generate_series(1, length(flat) - 7) i)
       limit 1;
      if found is not null then return found; end if;
    end if;
  end loop;
  return null;
end $$;

-- Called by the bmc-webhook function, after it has checked the signature,
-- with the whole event as BMC sent it. p_qualifies says whether any extra in
-- it is the API one. Idempotent: BMC retries, and the same payment can come
-- as .created then .updated.
create or replace function public.bmc_record(p_event jsonb, p_qualifies boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  d        jsonb := coalesce(p_event->'data', '{}'::jsonb);
  pid      bigint := nullif(d->>'id', '')::bigint;
  typ      text := coalesce(p_event->>'type', '');
  live     boolean := coalesce((p_event->>'live_mode')::boolean, true);
  answers  text[];
  titles   text;
  refunded boolean;
  prev     bmc_purchases;
  who      uuid;
  outcome  text;
begin
  if pid is null then raise exception 'event has no data.id'; end if;

  select coalesce(array_agg(a), '{}') into answers
    from jsonb_array_elements(coalesce(d->'extras', '[]'::jsonb)) e,
         jsonb_array_elements_text(coalesce(e->'question_answers', '[]'::jsonb)) a;
  select string_agg(e->>'title', ', ') into titles
    from jsonb_array_elements(coalesce(d->'extras', '[]'::jsonb)) e;

  refunded := typ like '%.refunded' or d->>'status' = 'refunded' or d->>'refunded' = 'true';
  select * into prev from bmc_purchases where id = pid;

  if refunded then
    outcome := 'refunded';
    who := prev.user_id;
    -- Only what this payment unlocked. Access you granted by hand stays,
    -- and so does access another (unrefunded) purchase of theirs paid for.
    update api_access set purchase_id = (
        select id from bmc_purchases
         where user_id = who and status = 'matched' and id <> pid
         order by created_at limit 1)
     where source = 'bmc' and purchase_id = pid
       and exists (select 1 from bmc_purchases
                    where user_id = who and status = 'matched' and id <> pid);
    delete from api_access where source = 'bmc' and purchase_id = pid;
  elsif not live then
    outcome := 'test';                   -- "Send Test" in BMC: never unlocks
  elsif not p_qualifies then
    outcome := 'other';                  -- some other Extra
  elsif prev.status = 'matched' then
    outcome := 'matched';                -- already done (retry or .updated)
    who := prev.user_id;
  else
    who := bmc_find_code(answers || array[d->>'support_note', d->>'message']);
    outcome := case when who is null then 'unmatched' else 'matched' end;
    if who is not null then
      insert into api_access (user_id, source, purchase_id)
      values (who, 'bmc', pid)
      on conflict (user_id) do nothing;  -- already unlocked: keep what's there
    end if;
  end if;

  insert into bmc_purchases as b (id, event_type, live_mode, status, user_id, matched_by,
    supporter_name, supporter_email, answers, note, extra_titles, amount, currency, raw)
  values (pid, typ, live, outcome, who,
    case when outcome = 'matched' then coalesce(prev.matched_by, 'friend code') end,
    d->>'supporter_name', d->>'supporter_email', answers,
    nullif(btrim(coalesce(d->>'support_note', d->>'message', '')), ''),
    titles, nullif(d->>'amount', '')::numeric, d->>'currency', p_event)
  on conflict (id) do update set
    event_type = excluded.event_type, live_mode = excluded.live_mode,
    status = excluded.status, user_id = excluded.user_id,
    matched_by = case when excluded.status = 'matched' then b.matched_by else excluded.matched_by end,
    supporter_name = excluded.supporter_name, supporter_email = excluded.supporter_email,
    answers = excluded.answers, note = excluded.note, extra_titles = excluded.extra_titles,
    amount = excluded.amount, currency = excluded.currency, raw = excluded.raw,
    updated_at = now();

  return jsonb_build_object('purchase', pid, 'status', outcome, 'user_id', who);
end $$;

-- ------------------------------------------------------------ admin panel

create or replace function public.admin_grant_api_access(p_user uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles where id = p_user) then raise exception 'No such account.'; end if;
  insert into api_access (user_id, source, note)
  values (p_user, 'admin', nullif(left(btrim(coalesce(p_note, '')), 200), ''))
  on conflict (user_id) do update
    set note = coalesce(excluded.note, api_access.note);
end $$;

create or replace function public.admin_revoke_api_access(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from api_access where user_id = p_user;   -- trigger deletes their keys
end $$;

-- An unmatched (or mistyped) purchase, given to the right account by hand.
create or replace function public.admin_assign_purchase(p_purchase bigint, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare st text;
begin
  select status into st from bmc_purchases where id = p_purchase;
  if st is null then raise exception 'No such purchase.'; end if;
  if st = 'refunded' then raise exception 'That purchase was refunded.'; end if;
  if not exists (select 1 from profiles where id = p_user) then raise exception 'No such account.'; end if;
  update bmc_purchases set status = 'matched', user_id = p_user, matched_by = 'admin', updated_at = now()
   where id = p_purchase;
  insert into api_access (user_id, source, purchase_id)
  values (p_user, 'bmc', p_purchase)
  on conflict (user_id) do nothing;
end $$;

-- Not an API purchase after all (a tip, a test, junk): off the unmatched list.
create or replace function public.admin_dismiss_purchase(p_purchase bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  update bmc_purchases set status = 'other', updated_at = now()
   where id = p_purchase and status = 'unmatched';
end $$;

-- ------------------------------------------------------------------ grants

revoke all on function
  public.api_access_gone(),
  public.bmc_find_code(text[]),
  public.bmc_record(jsonb, boolean),
  public.admin_grant_api_access(uuid, text),
  public.admin_revoke_api_access(uuid),
  public.admin_assign_purchase(bigint, uuid),
  public.admin_dismiss_purchase(bigint)
from public, anon, authenticated;

grant execute on function
  public.bmc_record(jsonb, boolean),
  public.admin_grant_api_access(uuid, text),
  public.admin_revoke_api_access(uuid),
  public.admin_assign_purchase(bigint, uuid),
  public.admin_dismiss_purchase(bigint)
to service_role;

grant all on public.api_access, public.bmc_purchases to service_role;
