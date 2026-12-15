-- queue_event_digests: look only at events that can be due.
--
-- It used to join and group every event and active session before the date filter ran, on
-- every cron tick. A digest is due only for an event whose day is at most five days back
-- (day + round, 08:00 London, must fall in the last two days), so those events are selected
-- first. An event with no date takes its day from its first registration: it can only be due
-- if some active session registered in the last seven days. Which digests are queued is
-- unchanged. The signature is unchanged, so grants stay.
--
-- Rollback: re-create the function from 20260925092000_event_digest.sql.

set local lock_timeout = '5s';

create or replace function public.queue_event_digests(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count int;
  v_today date := (p_now at time zone 'Europe/London')::date;
begin
  with candidates as (
    select e.id, e.user_id, e.event_date
      from public.events e
     where e.event_date between v_today - 5 and v_today
        or (e.event_date is null
            and exists (select 1 from public.sessions r
                         where r.event_id = e.id and r.status = 'active'
                           and r.registered_at >= p_now - interval '7 days'))
  ),
  event_days as (
    select c.id as event_id,
           c.user_id,
           coalesce(c.event_date,
                    (min(s.registered_at) at time zone 'Europe/London')::date) as day
      from candidates c
      join public.sessions s on s.event_id = c.id and s.status = 'active'
     group by c.id, c.user_id, c.event_date
  ),
  due as (
    select d.event_id, d.user_id, r.round
      from event_days d
      cross join (values (1), (2)) as r(round)
     where ((d.day + r.round) + time '08:00') at time zone 'Europe/London' <= p_now
       and ((d.day + r.round) + time '08:00') at time zone 'Europe/London' > p_now - interval '2 days'
  ),
  claimed as (
    insert into public.event_digests(event_id, round)
    select event_id, round from due
    on conflict do nothing
    returning event_id, round
  )
  insert into public.jobs(type, user_id, payload)
  select 'event_digest', d.user_id, jsonb_build_object('event_id', c.event_id, 'round', c.round)
    from claimed c
    join due d using (event_id, round);

  get diagnostics v_count = row_count;
  return v_count;
end $fn$;

-- Restated so a manual drop and recreate cannot leave it callable by anyone else.
revoke execute on function public.queue_event_digests(timestamptz) from public, anon, authenticated;
grant  execute on function public.queue_event_digests(timestamptz) to service_role;
