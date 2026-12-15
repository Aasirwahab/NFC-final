-- T-017 follow-up (privacy, P1): the privacy page promises pilot requests are kept for
-- twelve months from last activity, but nothing deleted early_access_requests.
-- purge_expired_sessions keeps its signature and return value (sessions purged); it now
-- also deletes pilot requests with no activity for a fixed 12 months (independent of p_months). Approved rows are never
-- purged: they are the rep access allow-list (20261204100000_rep_access_approval.sql).
-- Last activity is the latest of created_at and updated_at (every staff action touches
-- updated_at through the set_updated_at trigger).
--
-- Rollback: re-create the function from 20261204120000_card_leads_retention.sql.

create or replace function public.purge_expired_sessions(p_months int, p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_ids   uuid[];
  v_cards uuid[];
begin
  if p_months is null or p_months < 1 then
    raise exception 'retention must be at least one month';
  end if;

  -- Pilot requests: unapproved only (an approved row is an access grant). The privacy
  -- page promises twelve months, so the cutoff is fixed and does not follow p_months
  -- (the session retention setting, which may be shorter).
  delete from public.early_access_requests
   where approved_at is null
     and greatest(created_at, updated_at) < p_now - make_interval(months => 12);

  -- The lead foreign key also removes queued and completed notification jobs.
  delete from public.card_leads
   where greatest(created_at, consent_at) < p_now - make_interval(months => p_months);

  select array_agg(s.id), array_agg(s.card_id)
    into v_ids, v_cards
    from public.sessions s
   where greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
         < p_now - make_interval(months => p_months)
     and not exists (
       select 1 from public.bookings b
        where b.session_id = s.id
          and b.status in ('confirmed', 'rescheduled')
     );

  if v_ids is null then
    return 0;
  end if;

  delete from public.bookings where session_id = any(v_ids);
  delete from public.sessions where id = any(v_ids);
  update public.cards set status = 'voided' where id = any(v_cards) and status <> 'voided';

  return cardinality(v_ids);
end $fn$;
