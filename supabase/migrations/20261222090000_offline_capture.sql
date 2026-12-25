-- Rollback: drop sessions_mark_permanent_removal and mark_permanent_session_removal().
-- Drop the new create_rep_lead, create_card_free_lead and save_session_details signatures.
-- Restore their prior bodies/grants, lock_session_tree and pick_event(uuid, boolean) from 20261210023358.
-- Drop pick_event(uuid, boolean, timestamptz). Restore purge_expired_sessions from
-- 20261210050000 and purge_backlog_exists from 20261209097000.
-- Drop sessions.offline_save_id and deleted_session_markers.

-- New leads accept captures less than 30 days old. Keep owner-scoped removal
-- markers for 60 days to cover ordinary offline retries.
create table public.deleted_session_markers (
  session_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  deleted_at timestamptz not null default clock_timestamp(),
  primary key (user_id, session_id)
);
create index deleted_session_markers_age_idx on public.deleted_session_markers(deleted_at);
alter table public.deleted_session_markers enable row level security;
revoke all on public.deleted_session_markers from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.deleted_session_markers to service_role;

-- Catch hard deletes (including cascades) and permanent voids, including card
-- returns. A first-visit removal request is reversible until purge deletes it.
create function public.mark_permanent_session_removal()
returns trigger language plpgsql security definer set search_path = ''
as $fn$
begin
  if tg_op = 'UPDATE' then
    if old.status = new.status or new.status <> 'voided' then return null; end if;
  end if;
  -- Account erasure cascades existing markers. Its session cascade cannot leave
  -- a marker owned by the deleted account, and the creator requires a live account.
  -- The cascade locks the user before its sessions. This trigger already holds the
  -- session row, so fail fast (55P03, retry the transaction) if taking key share
  -- would wait. When called by the cascade itself the user is already absent.
  perform 1 from auth.users where id = old.user_id for key share nowait;
  if not found then return null; end if;
  insert into public.deleted_session_markers (session_id, user_id)
  values (old.id, old.user_id)
  on conflict (user_id, session_id) do update set deleted_at = excluded.deleted_at;
  return null;
end $fn$;
revoke execute on function public.mark_permanent_session_removal() from public, anon, authenticated, service_role;
create trigger sessions_mark_permanent_removal
  after delete or update of status on public.sessions
  for each row execute function public.mark_permanent_session_removal();

insert into public.deleted_session_markers (session_id, user_id)
select id, user_id from public.sessions where status = 'voided';

-- Only an operation UUID is needed to acknowledge a lost save response.
alter table public.sessions add column offline_save_id uuid;

create function public.pick_event(p_user_id uuid, p_allow_nearest boolean, p_at timestamptz)
returns uuid
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_tz    text;
  v_today date;
  v_id    uuid;
begin
  select timezone into v_tz from public.profiles where id = p_user_id;
  begin
    v_today := (p_at at time zone coalesce(v_tz, 'UTC'))::date;
  exception when others then
    -- An unrecognised zone name must never stop a first tap.
    v_today := (p_at at time zone 'UTC')::date;
  end;

  select id into v_id
    from public.events
   where user_id = p_user_id
     and name <> 'Unsorted'
     and event_date is not null
     and (p_allow_nearest or event_date between v_today - 2 and v_today + 1)
   order by (event_date between v_today - 2 and v_today + 1) desc,
            abs(event_date - v_today), event_date desc, created_at desc
   limit 1;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.events (user_id, name, niches)
  values (
    p_user_id,
    'Unsorted',
    coalesce(
      (select niches from public.events
        where user_id = p_user_id order by created_at desc limit 1),
      '[]'::jsonb)
  )
  on conflict (user_id) where name = 'Unsorted' do nothing
  returning id into v_id;
  if v_id is not null then
    return v_id;
  end if;

  select id into v_id
    from public.events
   where user_id = p_user_id and name = 'Unsorted';
  return v_id;
end $fn$;
revoke execute on function public.pick_event(uuid, boolean, timestamptz) from public, anon, authenticated, service_role;

create or replace function public.pick_event(p_user_id uuid, p_allow_nearest boolean)
returns uuid
language sql set search_path = public, pg_temp
as $fn$
  select public.pick_event(p_user_id, p_allow_nearest, now());
$fn$;

drop function public.create_card_free_lead(uuid);

-- Preserve card-before-session locking and also lock IDs that are not yet
-- visible. A delete that arrives during an initial insert then waits for it.
create or replace function public.lock_session_tree(p_session_id uuid) returns void
language plpgsql set search_path = public, pg_temp
as $fn$
declare
  v_card uuid;
begin
  select card_id into v_card from public.sessions where id = p_session_id;
  perform public.lock_card(v_card);
  perform public.lock_session(p_session_id);
  -- If a bind or card registration won between the reads, retry in order.
  if exists (select 1 from public.sessions
              where id = p_session_id and card_id is distinct from v_card) then
    raise exception 'session_card_changed' using errcode = '40001';
  end if;
end $fn$;

create function public.create_card_free_lead(p_session_id uuid, p_captured_at timestamptz)
returns uuid
language plpgsql set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := auth.uid();
  v_at timestamptz := coalesce(p_captured_at, statement_timestamp());
  v_session public.sessions;
  v_event uuid;
  v_seq int;
begin
  if v_user is null then raise exception 'not_signed_in' using errcode = '42501'; end if;
  perform 1 from auth.users where id = v_user for key share;
  if not found then raise exception 'not_signed_in' using errcode = '42501'; end if;

  perform public.lock_session_tree(p_session_id);
  -- An FK cascade or direct delete also serializes on the physical row. Read the
  -- marker under a fresh snapshot after waiting for any such delete to commit.
  select * into v_session from public.sessions where id = p_session_id for update;
  if exists (
    select 1 from public.deleted_session_markers
     where user_id = v_user and session_id = p_session_id
  ) then
    raise exception 'lead_deleted' using errcode = 'P5A01';
  end if;
  if v_session.id is not null then
    if v_session.user_id <> v_user then
      raise exception 'lead_conflict' using errcode = 'P5A02';
    end if;
    if v_session.status = 'voided' then
      raise exception 'lead_deleted' using errcode = 'P5A01';
    end if;
    if v_session.erasure_requested_at is not null then
      raise exception 'lead_conflict' using errcode = 'P5A02';
    end if;
    return v_session.id;
  end if;
  if not isfinite(v_at) or v_at <= statement_timestamp() - interval '720 hours' then
    raise exception 'invalid_captured_at' using errcode = 'P5A04';
  end if;
  -- Even a severely mis-set phone clock should not stop a rep recording someone.
  v_at := least(v_at, statement_timestamp());

  v_event := public.pick_event(v_user, true, v_at);
  update public.events
     set next_card_sequence = next_card_sequence + 1
   where id = v_event and user_id = v_user
  returning next_card_sequence - 1 into v_seq;

  insert into public.sessions (id, user_id, event_id, event_sequence_number, colour_tag, registered_by, registered_at)
  values (p_session_id, v_user, v_event, v_seq, public.colour_for_sequence(v_seq), 'manual', v_at);
  insert into public.session_events(session_id, type) values (p_session_id, 'registered');
  return p_session_id;
end $fn$;
revoke execute on function public.create_card_free_lead(uuid, timestamptz) from public, anon, authenticated, service_role;

create function public.create_rep_lead(p_session_id uuid, p_rep_id uuid, p_captured_at timestamptz)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
  v_id uuid;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_rep_id::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_rep_id)::text, true);
  v_id := public.create_card_free_lead(p_session_id, p_captured_at);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  return v_id;
end $fn$;

revoke execute on function public.create_rep_lead(uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.create_rep_lead(uuid, uuid, timestamptz) to service_role;

create or replace function public.create_rep_lead(p_session_id uuid, p_rep_id uuid)
returns uuid
language sql security definer set search_path = ''
as $fn$
  select public.create_rep_lead(p_session_id, p_rep_id, null);
$fn$;

drop function if exists public.save_session_details(uuid, uuid, jsonb, boolean, integer, uuid);

CREATE OR REPLACE FUNCTION public.save_session_details(p_session_id uuid, p_user_id uuid, p_details jsonb, p_enqueue boolean, p_expected_revision integer, p_offline_save_id uuid, p_online_edit boolean default false)
 RETURNS sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
  v_problems text[];
  v_custom_problems text := nullif(btrim(p_details->>'custom_problems'), '');
  v_conversational boolean;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active'
     and erasure_requested_at is null for update;
  if exists (
    select 1 from public.deleted_session_markers
     where user_id = p_user_id and session_id = p_session_id
  ) then
    raise exception 'lead_deleted' using errcode = 'P5A01';
  end if;
  if v_session.id is null then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  -- Revisioned saves carry the last acknowledged server revision.
  -- An identical operation may have committed even if its response was lost.
  if p_expected_revision is not null then
    if v_session.offline_save_id = p_offline_save_id
       and v_session.details_revision - 1 = p_expected_revision then
      return v_session;
    end if;
    if v_session.details_revision <> p_expected_revision
       or (not coalesce(p_online_edit, false) and p_expected_revision = 0 and v_session.details_completed_at is not null) then
      raise exception 'lead_changed' using errcode = 'P5A03';
    end if;
  end if;

  v_problems := case
    when jsonb_array_length(coalesce(p_details->'problems', '[]'::jsonb)) > 0
      then array(select jsonb_array_elements_text(p_details->'problems'))
    when v_session.details_completed_at is null
      then coalesce(v_session.prospect_picked_problems, '{}')
    else '{}'::text[]
  end;
  v_conversational := cardinality(v_problems) > 0 or v_custom_problems is not null;
  -- A card can hold private contact details before a conversation. Keep
  -- details_completed_at null so its visitor still sees the rep's portfolio.

  update public.sessions s
     set prospect_name    = nullif(p_details->>'prospect_name', ''),
         prospect_company = nullif(p_details->>'prospect_company', ''),
         prospect_email   = nullif(p_details->>'prospect_email', ''),
         prospect_phone   = nullif(p_details->>'prospect_phone', ''),
         linkedin_url     = nullif(p_details->>'linkedin_url', ''),
         niche            = nullif(p_details->>'niche', ''),
         problems         = v_problems,
         custom_problems  = v_custom_problems,
         memorable_info   = nullif(p_details->>'memorable_info', ''),
         prospect_website = nullif(p_details->>'prospect_website', ''),
         offline_save_id      = p_offline_save_id,
         details_revision      = s.details_revision + 1,
         details_completed_at  = case when v_conversational then now() end,
         generated_pitch       = case when v_conversational then s.generated_pitch end,
         -- Over budget: a pitch that already exists stays only while the name and company it
         -- was written for are unchanged; otherwise it would describe the wrong person, so
         -- the template shows.
         enrichment_status     = case when not v_conversational then 'pending'
                                      when p_enqueue then 'queued'
                                      when s.enrichment_status = 'completed'
                                       and s.prospect_name    is not distinct from nullif(p_details->>'prospect_name', '')
                                       and s.prospect_company is not distinct from nullif(p_details->>'prospect_company', '')
                                        then 'completed'
                                      else 'failed' end,
         enrichment_last_error = case when not v_conversational or p_enqueue then null
                                      when s.enrichment_status = 'completed'
                                       and s.prospect_name    is not distinct from nullif(p_details->>'prospect_name', '')
                                       and s.prospect_company is not distinct from nullif(p_details->>'prospect_company', '')
                                        then s.enrichment_last_error
                                      else 'daily_budget' end
   where s.id = v_session.id
  returning * into v_session;

  insert into public.session_events(session_id, type)
  values (p_session_id, 'details_saved');

  if v_conversational and p_enqueue then
    insert into public.jobs(type, session_id, user_id, payload)
    values ('enrich', p_session_id, p_user_id,
            jsonb_build_object('details_revision', v_session.details_revision))
    on conflict (session_id, type) where status in ('queued', 'running') do update
       set payload = jobs.payload || excluded.payload,
           steps = '{}'::jsonb,
           run_after = now(),
           last_error = null
     where jobs.status = 'queued';
  else
    update public.jobs
       set status = 'dead',
           last_error = case when v_conversational then 'daily_budget' else 'no_conversation' end,
           locked_at = null,
           locked_by = null
     where session_id = p_session_id and type = 'enrich'
       and (status = 'queued' or (not v_conversational and status = 'running'));
  end if;

  return v_session;
end $function$;
revoke execute on function public.save_session_details(uuid, uuid, jsonb, boolean, integer, uuid, boolean) from public, anon, authenticated;
grant execute on function public.save_session_details(uuid, uuid, jsonb, boolean, integer, uuid, boolean) to service_role;

create or replace function public.save_session_details(
  p_session_id uuid, p_user_id uuid, p_details jsonb, p_enqueue boolean default true
) returns public.sessions
language sql security definer set search_path = ''
as $fn$
  select public.save_session_details(p_session_id, p_user_id, p_details, p_enqueue, null, null);
$fn$;

create or replace function public.purge_expired_sessions(
  p_months int, p_now timestamptz default now(), p_limit int default 500
)
returns int
language plpgsql security definer
set search_path = public, pg_temp
set lock_timeout = '10s'
as $fn$
declare
  v_cand record;
  v_session record;
  v_count int := 0;
  v_n int;
begin
  if p_months is null or p_months < 1 then
    raise exception 'retention must be at least one month';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception 'batch must be 1 to 500';
  end if;

  -- A second purge (a cron run whose lease lapsed) does nothing and returns null; the cron
  -- then stops without publishing anything and tries again later.
  if not pg_try_advisory_xact_lock(hashtextextended('purge_expired_sessions', 0)) then
    return null; -- busy: distinct from "nothing was due" (0), so the cron cannot call the day done
  end if;
  -- The bookings lock, taken while this transaction holds nothing else. After it, purge only
  -- TRIES the card and session locks, so it never waits on an advisory lock while it holds rows.
  perform public.lock_bookings();

  -- An approved pilot request is an active access grant.
  delete from public.early_access_requests
   where approved_at is null
     and greatest(created_at, updated_at) < p_now - make_interval(months => 12);

  delete from public.bookings
   where session_id is null
     and coalesce(starts_at, created_at) < p_now - make_interval(months => 12);

  -- Backstop for racing Cal.com deliveries, SCRUB ONLY: purge never updates bookings.session_id
  -- (that foreign-key update needs a key-share lock on a session row, which purge must not
  -- wait for). Linking stays in record_booking. A replacement recorded unlinked while its
  -- predecessor's session was being erased has its attendee data scrubbed, and its UID
  -- tombstoned, down the chain. Stated guarantee: gone by the next purge run, within a day.
  loop
    with hit as (
      select r.id from public.bookings r
       where r.provider = 'cal.com' and r.session_id is null
         and r.rescheduled_from_uid is not null
         and encode(sha256(convert_to(r.rescheduled_from_uid, 'UTF8')), 'hex') in (
               select uid_hash from public.erased_booking_uids)
         and (r.prospect_email is not null or r.prospect_name is not null
              or encode(sha256(convert_to(r.provider_event_id, 'UTF8')), 'hex') not in (
                   select uid_hash from public.erased_booking_uids))
    ), scrubbed as (
      update public.bookings b set prospect_email = null, prospect_name = null
        from hit where b.id = hit.id
      returning b.provider_event_id
    ), tomb as (
      insert into public.erased_booking_uids(uid_hash)
      select encode(sha256(convert_to(provider_event_id, 'UTF8')), 'hex') from scrubbed
      on conflict do nothing
      returning 1
    )
    select count(*) into v_n from scrubbed;
    exit when v_n = 0;
  end loop;

  -- Legacy rows: unlinked bookings that existed when this migration ran carry no link to a
  -- predecessor (the old RPC never stored one), so the chain backstop cannot reach them. Their
  -- attendee data is scrubbed once the meeting itself is over by 7 days (the meeting's start,
  -- or, with no start time, creation, and only for a cancelled or rescheduled one). An upcoming
  -- or recent meeting always keeps its attendee; rows recorded after the migration are never
  -- touched by this rule. Guarantee for legacy replacements: seven days after their meeting.
  update public.bookings set prospect_email = null, prospect_name = null
   where legacy_unlinked and session_id is null
     and (prospect_email is not null or prospect_name is not null)
     and ((starts_at is not null and starts_at < p_now - interval '7 days')
          or (starts_at is null and status in ('cancelled', 'rescheduled')
              and created_at < p_now - interval '7 days'));

  -- Candidates are read without locks. Each is then locked in the rule's order by TRYING the
  -- card and session locks (a busy one is skipped, retried next run), then its row, and only
  -- then rechecked, in a separate statement with a fresh snapshot, so a booking or an
  -- activity that landed since the candidate list was read keeps the session.
  for v_cand in
    select s.id, s.card_id from public.sessions s
     where s.erasure_requested_at <= p_now - interval '168 hours'
        or (
          s.erasure_requested_at is null
          and greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
              < p_now - make_interval(months => p_months)
          and not exists (
            select 1 from public.bookings b
             where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
             -- A by-hand mark protects a lead only for the normal period from its meeting, or from
             -- the mark when undated; never beyond it.
             and (b.provider <> 'manual'
                  or greatest(b.starts_at, b.created_at) >= p_now - make_interval(months => p_months))
          )
        )
     order by s.erasure_requested_at asc nulls last, s.id
     limit p_limit
  loop
    continue when not public.try_lock_card(v_cand.card_id);
    continue when not public.try_lock_session(v_cand.id);
    perform 1 from public.sessions where id = v_cand.id and card_id is not distinct from v_cand.card_id
       for update skip locked;
    continue when not found;
    select s.id, s.user_id into v_session from public.sessions s
     where s.id = v_cand.id
       and (s.erasure_requested_at <= p_now - interval '168 hours'
         or (s.erasure_requested_at is null
             and greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
                 < p_now - make_interval(months => p_months)
             and not exists (
               select 1 from public.bookings b
                where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
             -- A by-hand mark protects a lead only for the normal period from its meeting, or from
             -- the mark when undated; never beyond it.
             and (b.provider <> 'manual'
                  or greatest(b.starts_at, b.created_at) >= p_now - make_interval(months => p_months))
             )));
    if found and public.delete_session(v_session.id, v_session.user_id) then
      v_count := v_count + 1;
    end if;
  end loop;

  -- The lead foreign key also removes queued and completed notification jobs.
  delete from public.card_leads
   where greatest(created_at, consent_at) < p_now - make_interval(months => p_months);

  -- Take marker row locks last so an account cascade waiting for a marker
  -- never blocks any further work in this transaction. Preserve markers written
  -- by this pass even when p_now advances the retention cutoff in a test.
  with expired as (
    select user_id, session_id from public.deleted_session_markers
     where deleted_at < p_now - interval '1440 hours'
       and deleted_at < statement_timestamp()
     order by deleted_at, user_id, session_id
     limit p_limit for update skip locked
  )
  delete from public.deleted_session_markers m using expired e
   where m.user_id = e.user_id and m.session_id = e.session_id;

  return v_count;
end $fn$;

create or replace function public.purge_backlog_exists(p_months int, p_now timestamptz default now())
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1 from public.deleted_session_markers
     where deleted_at < p_now - interval '1440 hours'
  ) or exists (
    select 1 from public.sessions s
     where s.erasure_requested_at <= p_now - interval '168 hours'
        or (
          s.erasure_requested_at is null
          and greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
              < p_now - make_interval(months => p_months)
          and not exists (
            select 1 from public.bookings b
             where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
             and (b.provider <> 'manual'
                  or greatest(b.starts_at, b.created_at) >= p_now - make_interval(months => p_months))
          )
        )
  );
$fn$;
