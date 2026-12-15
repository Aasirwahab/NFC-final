-- T-030: card_leads follow the same retention as sessions (the privacy page promises
-- twelve months). purge_expired_sessions keeps its signature and its return value (the
-- number of sessions purged); it now also deletes card leads older than p_months.
--
-- Rollback: re-create the function from 20260928090000_followup_and_retention.sql.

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
