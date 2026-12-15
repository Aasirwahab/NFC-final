set local lock_timeout = '5s';

-- Rollback:
-- alter table public.sessions drop column prospect_visit_token_hash;
-- alter table public.prospect_requests drop column alert_sent_at;
--
-- Proof for "Remove my details" from a prospect who never submitted anything: the first
-- browser to open a physical card's page gets a private HttpOnly token (route
-- /api/landing/[code]/visit); only its SHA-256 hash is kept here. No personal data.
--
-- Validate separately so the scan does not hold the schema change’s exclusive lock.
alter table public.sessions add column prospect_visit_token_hash text;
alter table public.sessions
  add constraint sessions_prospect_visit_token_hash_check
  check (prospect_visit_token_hash is null or prospect_visit_token_hash ~ '^[a-f0-9]{64}$')
  not valid;
-- Add the alert column before cutover. The backfill runs independently in 20261208140000
-- and must not hold an ACCESS EXCLUSIVE lock on prospect_requests.
alter table public.prospect_requests add column alert_sent_at timestamptz;
