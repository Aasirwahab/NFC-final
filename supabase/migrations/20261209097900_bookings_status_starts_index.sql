-- Apply this file on its own, outside a transaction (psql without -1, or the Supabase SQL
-- editor one statement at a time): CREATE INDEX CONCURRENTLY cannot run inside one. It builds
-- the index without blocking writes. `if not exists` makes a rerun harmless. If it fails
-- halfway it leaves an INVALID index: drop it and rerun.
-- Why: upcoming bookings (lib/db/bookings.ts) filter status and starts_at.
-- Rollback: drop index concurrently public.bookings_status_starts_at;
create index concurrently if not exists bookings_status_starts_at
  on public.bookings(status, starts_at);
