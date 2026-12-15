set local lock_timeout = '5s';

-- Rollback: drop index public.prospect_requests_unalerted;

-- Build ahead of the alert cutover so the backfill holds no index-build lock.
-- Deliberately not CONCURRENTLY: every migration is applied inside BEGIN ... COMMIT (see
-- docs/RELEASE-v0.3.0.md), where CREATE INDEX CONCURRENTLY is refused, and `db push` also
-- wraps each file in a transaction. prospect_requests is small, so the SHARE lock that
-- blocks its writes lasts milliseconds, and lock_timeout makes it give up rather than
-- queue behind a long transaction.
create index prospect_requests_unalerted on public.prospect_requests(created_at)
  where status = 'open' and alert_sent_at is null;
