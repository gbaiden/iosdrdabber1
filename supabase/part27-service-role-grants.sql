-- part27: give service_role (the secret key) access to the tables again.
--
-- This project never got Supabase's old default grants to service_role on
-- tables in public, so the secret key hits "permission denied for table ..."
-- everywhere (the admin panel, and the rekey script's first failure on
-- profiles). The app is unaffected: it runs as authenticated, which parts 4,
-- 21 and 23 grant explicitly.
--
-- service_role bypasses RLS, so this hands it everything. That is what it is
-- for, and it is safe only because the secret key never leaves your own
-- machine (admin.env, rekey script). Never put it in the app.

grant usage on schema public to service_role;
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- future tables too, so a new part doesn't break the panel again
alter default privileges in schema public grant all on tables    to service_role;
alter default privileges in schema public grant all on sequences to service_role;
