-- T-017 follow-up (security, P1): showcase_items and showcase_quote were created
-- without the explicit revoke the table-write migration (20261204090000) requires.
-- Default privileges cover a migration-role create, but a table created by
-- supabase_admin (dashboard/CLI) is still granted to the API roles, so say it here.
--
-- The app reads and writes these tables only through the service-role client
-- (lib/db/showcase.ts), which this migration does not touch. The owner RLS
-- policies stay as a second layer.
--
-- Rollback: grant select, insert, update, delete on public.showcase_items,
-- public.showcase_quote to authenticated;  (re-opens the direct-write path).

revoke all on table public.showcase_items from public, anon, authenticated;
revoke all on table public.showcase_quote from public, anon, authenticated;
