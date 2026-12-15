-- Apply this file on its own, outside a transaction (psql without -1, or the Supabase SQL
-- editor one statement at a time): CREATE INDEX CONCURRENTLY cannot run inside one. It builds
-- the index without blocking writes. `if not exists` makes a rerun harmless. If it fails
-- halfway it leaves an INVALID index: drop it and rerun.
-- Why: purge_expired_sessions and the erasure sweeps scan sessions for pending erasures.
-- Rollback: drop index concurrently public.sessions_erasure_requested;
create index concurrently if not exists sessions_erasure_requested
  on public.sessions(erasure_requested_at) where erasure_requested_at is not null;
