-- T-017 (security, P0): the API roles get no table or sequence privileges at all.
--
-- ROLLBACK (undoes this migration; run only if something legitimately needs the
-- user-JWT PostgREST path again; it re-opens the direct-write hole described below):
--
--   grant select, insert, update, delete, truncate, references, trigger
--     on all tables in schema public to authenticated;
--   grant usage, select, update on all sequences in schema public to authenticated;
--   alter default privileges in schema public
--     grant select, insert, update, delete, truncate, references, trigger on tables to authenticated;
--   alter default privileges in schema public
--     grant usage, select, update on sequences to authenticated;
--
--   CAUTION: the blanket grant above also re-opens tables that earlier migrations
--   locked away on purpose (staff_audit_log, card_orders, early_access_requests,
--   screen_card_codes, weekly_digests). If you ever roll back, re-run those tables'
--   own revokes afterwards.
--
--   (the anon grants were already withheld by earlier migrations and stay withheld;
--    to put back Supabase's stock anon grants too, repeat the lines above for anon)
--
-- Why: most tables carry an RLS policy `for all ... using (user_id = auth.uid())`
-- for signed-in users, and only `anon` was ever revoked. Supabase grants every
-- table in public to `authenticated` by default, so any rep who signs up could
-- take the public anon key plus their own JWT and call /rest/v1/<table> to insert,
-- update or delete their own rows directly, skipping the app's validation, chat
-- caps, review holds and job queueing.
--
-- Why this is safe: the app never reads or writes data as the signed-in user. The
-- request-scoped client (lib/db/server.ts) and the proxy only call supabase.auth.*;
-- every .from() and .rpc() goes through the service-role client, which this
-- migration does not touch. RLS policies are left in place as a second layer.
--
-- Written to be safe against tables this branch does not know about (production
-- has migrations applied that are not on every branch): it loops over whatever
-- exists in schema public instead of naming tables.

do $$
declare
  r record;
begin
  -- Tables, partitioned tables, views, materialised views, foreign tables.
  for r in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p', 'v', 'm', 'f')
  loop
    execute format('revoke all on table public.%I from public, anon, authenticated', r.relname);
  end loop;

  -- Sequences (serial/identity columns): usage lets a caller advance them.
  for r in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind = 'S'
  loop
    execute format('revoke all on sequence public.%I from public, anon, authenticated', r.relname);
  end loop;
end $$;

-- Future tables and sequences created by this role must not hand these out either.
alter default privileges in schema public revoke all on tables    from public, anon, authenticated;
alter default privileges in schema public revoke all on sequences from public, anon, authenticated;

-- NOTE: on hosted Supabase the migration role usually cannot alter supabase_admin's
-- defaults, so a table created later in the dashboard SQL editor as supabase_admin
-- may still be granted to anon/authenticated. Create tables in migrations only.
-- On Supabase, objects made by the dashboard or CLI are owned by supabase_admin,
-- and its default privileges are separate. Applying them needs that role, so do it
-- only where the role exists and we are allowed to; never fail the migration on it.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_admin') then
    begin
      execute 'alter default privileges for role supabase_admin in schema public revoke all on tables from anon, authenticated';
      execute 'alter default privileges for role supabase_admin in schema public revoke all on sequences from anon, authenticated';
    exception when insufficient_privilege then
      raise notice 'skipped supabase_admin default privileges (insufficient privilege)';
    end;
  end if;
end $$;
