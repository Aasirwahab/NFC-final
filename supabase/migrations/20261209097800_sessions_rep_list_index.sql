-- Apply this file on its own, outside a transaction (psql without -1, or the Supabase SQL
-- editor one statement at a time): CREATE INDEX CONCURRENTLY cannot run inside one. It builds
-- the index without blocking writes. `if not exists` makes a rerun harmless. If it fails
-- halfway it leaves an INVALID index: drop it and rerun.
-- Why: the rep's session list (listSessions) filters user + active + not erased, newest first.
-- Rollback: drop index concurrently public.sessions_rep_list;
create index concurrently if not exists sessions_rep_list
  on public.sessions(user_id, registered_at desc)
  where status = 'active' and erasure_requested_at is null;
