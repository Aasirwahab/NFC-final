set local lock_timeout = '5s';

-- Rollback:
-- drop function public.queue_request_alerts(timestamptz);
-- (the alert_sent_at column and its index come from 20261208120000 and 20261209093000;
-- see their headers.) Dated after 20261209094000 on purpose: the sweep reads
-- sessions.erasure_requested_at, and `supabase db push` applies files in name order.
--
-- A callback request must never be lost between the notify job's last read and its
-- completion (the one-live-job rule swallows the enqueue, and the job's pass cap can
-- stop before a newer request is read). The request itself now says whether its rep
-- alert went out: the job alerts open requests with alert_sent_at null and stamps the
-- column after a successful send; queue_request_alerts (run by the minute cron)
-- re-queues any session still holding an unalerted open request.

-- An event tagged with consent_at (newer workers) belongs only to the request with that
-- consent_at: a late event for an older request must never stamp a newer one on the same
-- session. Old workers did not tag events; for those, use occurrence time, and for
-- pre-cutover open requests also accept an event after creation. Drain old workers first
-- so every sent alert has an event before this snapshot.
do $backfill$
declare
  v_cutover constant timestamptz := statement_timestamp();
  v_last uuid := '00000000-0000-0000-0000-000000000000';
  v_next uuid;
begin
  loop
    with batch as materialized (
      select id, session_id, status, consent_at, created_at
        from public.prospect_requests
       where id > v_last and alert_sent_at is null
       order by id
       limit 500
    ), events as (
      select b.id, b.status, min(e.occurred_at) as sent_at
        from batch b
        left join public.session_events e
          on e.session_id = b.session_id and e.type = 'request_alert_sent'
         and case
               when e.meta->>'consent_at' is not null
                 then (e.meta->>'consent_at')::timestamptz = b.consent_at
               -- An untagged event cannot say which request it was for: it counts only when the
               -- session has one request. With several it is ambiguous, so it counts as not
               -- sent and the sweep alerts the open one (a repeat email beats a lost one).
               when (select count(*) from public.prospect_requests o where o.session_id = b.session_id) = 1
                 then e.occurred_at >= coalesce(b.consent_at, b.created_at)
                   or (b.status = 'open' and b.created_at < v_cutover and e.occurred_at >= b.created_at)
               else false
             end
       group by b.id, b.status
    ), stamped as (
      update public.prospect_requests r
         set alert_sent_at = coalesce(e.sent_at, v_cutover)
        from events e
       where r.id = e.id and r.alert_sent_at is null
         and (e.sent_at is not null or e.status <> 'open')
    )
    select id into v_next from batch order by id desc limit 1;

    exit when v_next is null;
    v_last := v_next;
  end loop;
end $backfill$;

-- The sweep. A request younger than two minutes is left to its own enqueue; older ones
-- are queued here, and `on conflict do nothing` makes a live job a no-op. Bounded to
-- the last three days so a rep with no usable email is not retried for ever.
create function public.queue_request_alerts(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count int;
begin
  insert into public.jobs(type, session_id, user_id)
  select 'notify_contact', s.id, s.user_id
    from public.prospect_requests r
    join public.sessions s on s.id = r.session_id
    -- A rep with no email can never be alerted: not a retry case, so never re-queued.
    join auth.users u on u.id = s.user_id and u.email is not null
   where r.status = 'open'
     and r.alert_sent_at is null
     and r.created_at <  p_now - interval '2 minutes'
     and r.created_at >= p_now - interval '3 days'
     and s.status = 'active'
     -- A prospect who asked to be removed must not reach the rep through a late alert.
     and s.erasure_requested_at is null
   group by s.id, s.user_id
  on conflict do nothing;

  get diagnostics v_count = row_count;
  return v_count;
end $fn$;

revoke execute on function public.queue_request_alerts(timestamptz) from public, anon, authenticated;
grant execute on function public.queue_request_alerts(timestamptz) to service_role;
