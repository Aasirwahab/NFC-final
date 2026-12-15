set local lock_timeout = '5s';

-- See RELEASE-v0.3.0 for the definitions to restore if DB behaviour is rolled back.
-- Rollback of the additive parts: drop function public.restore_prospect_removal(uuid, uuid);
-- drop function public.save_card_lead(uuid, uuid, text, text, text, text, text, boolean, text, boolean, text);
-- Full erasure is shared by self-service removal, rep deletion and daily retention.

-- Constraints added NOT VALID in 20261209094000; these scan under a weak lock.
alter table public.card_leads validate constraint card_leads_session_id_fkey;
alter table public.card_leads validate constraint card_leads_visitor_token_hash_check;
alter table public.prospect_removals validate constraint prospect_removals_visitor_token_hash_check;
alter table public.prospect_removals validate constraint prospect_removals_status_check;
alter table public.prospect_removals validate constraint prospect_removals_session_id_fkey;

create or replace function public.delete_session(p_session_id uuid, p_user_id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_visitor_hash text;
begin
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id for update;
  if not found then return false; end if;

  -- Serialize with portfolio shares before removing any leads.
  perform 1 from public.cards where id = v_session.card_id for update;
  -- Only a live session still holds its card. A voided session's card is already voided, and
  -- a released one went back to stock and may now carry someone else's session: never void it.
  if v_session.status = 'active' then
    update public.cards set status = 'voided' where id = v_session.card_id;
  end if;
  select visitor_token_hash into v_visitor_hash
    from public.prospect_removals where session_id = p_session_id;
  -- Leads left while this session was live go with it (also cascaded by the foreign key);
  -- older ones are matched by the visitor's token hash.
  delete from public.card_leads where session_id = p_session_id;
  delete from public.card_leads
   where card_id = v_session.card_id
     and visitor_token_hash in (
       v_session.prospect_visit_token_hash, v_session.prospect_answer_token_hash, v_visitor_hash
     );
  -- Leads saved before v0.3.0 carry neither link. On this card, one left since this session
  -- was registered under an email the prospect gave (the rep's record or their own answers)
  -- is theirs; card_leads.email is stored lower-case. prospect_remove_session links these
  -- first, so they are hidden during the grace period too.
  delete from public.card_leads
   where card_id = v_session.card_id
     and session_id is null and visitor_token_hash is null
     and created_at >= v_session.registered_at
     and email in (lower(btrim(v_session.prospect_email)),
                   lower(btrim(v_session.prospect_submitted_email)));

  -- Session locks serialize this with deliveries that know the session, directly or
  -- through a booking. Save the hashes before deleting their source rows.
  insert into public.erased_booking_uids(uid_hash)
  select encode(sha256(convert_to(provider_event_id, 'UTF8')), 'hex')
    from public.bookings where session_id = p_session_id and provider = 'cal.com'
  on conflict do nothing;
  delete from public.bookings where session_id = p_session_id;

  update public.prospect_removals
     set status = 'erased', session_id = null, visitor_token_hash = null
   where session_id = p_session_id;
  -- Chat, events, drafts, ratings, requests and jobs cascade.
  delete from public.sessions where id = p_session_id;
  return true;
end $fn$;

drop function public.prospect_remove_session(uuid, uuid, text);
create function public.prospect_remove_session(
  p_session_id uuid, p_user_id uuid, p_proof text, p_visitor_token_hash text default null
) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  -- Only the card's live session: a voided or released one no longer owns the card, which may
  -- already carry another prospect's session.
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active' for update;
  if not found then return false; end if;

  if p_proof = 'first_visit' and v_session.erasure_requested_at is not null then
    return true; -- A retry neither creates another notice nor restarts the clock.
  end if;

  update public.cards set prospect_details_removed = true where id = v_session.card_id;
  -- The visitor's own leads follow the session from now on, even after a restore clears the hash.
  if p_visitor_token_hash is not null then
    update public.card_leads set session_id = p_session_id
     where card_id = v_session.card_id and visitor_token_hash = p_visitor_token_hash
       and session_id is null;
  end if;
  -- The same rule delete_session uses for leads from before v0.3.0, which carry no link.
  update public.card_leads set session_id = p_session_id
   where card_id = v_session.card_id
     and session_id is null and visitor_token_hash is null
     and created_at >= v_session.registered_at
     and email in (lower(btrim(v_session.prospect_email)),
                   lower(btrim(v_session.prospect_submitted_email)));
  if v_session.erasure_requested_at is null then
    insert into public.prospect_removals(user_id, event_id, proof, status, session_id, visitor_token_hash)
    values (p_user_id, v_session.event_id, p_proof, 'pending', p_session_id, p_visitor_token_hash);
  end if;

  if p_proof = 'first_visit' then
    update public.sessions set erasure_requested_at = now() where id = p_session_id;
    return true;
  end if;

  return public.delete_session(p_session_id, p_user_id);
end $fn$;

create function public.restore_prospect_removal(p_removal_id uuid, p_user_id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  select s.* into v_session
    from public.sessions s
    join public.prospect_removals r on r.session_id = s.id
   where r.id = p_removal_id and r.user_id = p_user_id and r.status = 'pending'
     and s.user_id = p_user_id and s.status = 'active'
     for update of s;
  if not found or v_session.erasure_requested_at is null
     or v_session.erasure_requested_at <= clock_timestamp() - interval '168 hours' then
    return false;
  end if;

  -- Recheck the same notice after locking the session: a competing restore may
  -- have already cleared it and a new removal could be pending on that session.
  update public.prospect_removals
     set status = 'restored', session_id = null, visitor_token_hash = null
   where id = p_removal_id and session_id = v_session.id and status = 'pending';
  if not found then return false; end if;

  update public.sessions set erasure_requested_at = null where id = v_session.id;
  update public.cards set prospect_details_removed = false where id = v_session.card_id;
  return true;
end $fn$;

revoke execute on function public.prospect_remove_session(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.prospect_remove_session(uuid, uuid, text, text) to service_role;
revoke execute on function public.restore_prospect_removal(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restore_prospect_removal(uuid, uuid) to service_role;

-- The 10-argument form stays (below) so v0.2.2 keeps working until the legacy overload is
-- dropped after the rollback window (a manual post-deploy statement in RELEASE-v0.3.0). This 11-argument form has no default
-- on the last parameter, so a 10-argument call can only resolve to the legacy overload.
create function public.save_card_lead(
  p_card_id uuid,
  p_expected_owner uuid,
  p_name text,
  p_email text,
  p_phone text,
  p_company text,
  p_note text,
  p_card_unverified boolean,
  p_consent_version text,
  p_notify boolean,
  p_visitor_token_hash text
) returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_card public.cards;
  v_lead_id uuid;
  v_session_id uuid;
begin
  -- Serialize with ops_reassign_card before checking the owner resolved by the route.
  select * into v_card from public.cards where id = p_card_id for update;
  if not found or v_card.user_id is distinct from p_expected_owner then
    raise exception 'card_owner_changed' using errcode = 'P0001';
  end if;

  if v_card.prospect_details_removed then
    raise exception 'card_removed' using errcode = 'P0002';
  end if;

  -- Tie the lead to the card's live session when the visitor is that session's prospect: their
  -- token is one the session holds, or nobody has claimed the session yet. Linked leads are
  -- erased with the session on every path (see delete_session). Another visitor's lead is not.
  select id into v_session_id from public.sessions
   where card_id = p_card_id and status = 'active'
     and (
       (prospect_visit_token_hash is null and prospect_answer_token_hash is null)
       or (p_visitor_token_hash is not null
           and p_visitor_token_hash in (prospect_visit_token_hash, prospect_answer_token_hash))
     );

  insert into public.card_leads (
    user_id, card_id, name, email, phone, company, note, card_unverified, consent_version,
    visitor_token_hash, session_id
  ) values (
    v_card.user_id, p_card_id, p_name, p_email, p_phone, p_company, p_note, p_card_unverified,
    p_consent_version, p_visitor_token_hash, v_session_id
  )
  on conflict (card_id, email) do nothing
  returning id into v_lead_id;

  if v_lead_id is not null and p_notify then
    insert into public.jobs (type, user_id, lead_id)
    values ('notify_card_lead', v_card.user_id, v_lead_id);
  end if;
  return v_lead_id is not null;
end $fn$;

revoke execute on function public.save_card_lead(uuid, uuid, text, text, text, text, text, boolean, text, boolean, text)
  from public, anon, authenticated;
grant execute on function public.save_card_lead(uuid, uuid, text, text, text, text, text, boolean, text, boolean, text)
  to service_role;

-- Legacy 10-argument form for v0.2.2 callers: same rules (removed card, linked session).
create or replace function public.save_card_lead(
  p_card_id uuid,
  p_expected_owner uuid,
  p_name text,
  p_email text,
  p_phone text,
  p_company text,
  p_note text,
  p_card_unverified boolean,
  p_consent_version text,
  p_notify boolean
) returns boolean
language sql
security invoker
set search_path = public, pg_temp
as $fn$
  select public.save_card_lead(
    p_card_id, p_expected_owner, p_name, p_email, p_phone, p_company, p_note,
    p_card_unverified, p_consent_version, p_notify, null::text);
$fn$;

create or replace function public.replace_prospect_request(
  p_session_id uuid,
  p_kind text,
  p_channel text,
  p_contact_value text,
  p_best_time text,
  p_consent_version text,
  p_requester_token_hash text,
  p_answer_token_hash text
) returns public.prospect_requests
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_request public.prospect_requests;
  v_answer_owner boolean;
begin
  select * into v_session from public.sessions
  where id = p_session_id and status = 'active' and erasure_requested_at is null for update;
  if not found then raise exception 'request_not_ready' using errcode = 'P0002'; end if;
  if v_session.followup_outcome in ('dropped', 'replied') or exists (
    select 1 from public.bookings where session_id = p_session_id
    and status in ('confirmed', 'rescheduled')
  ) then raise exception 'request_closed' using errcode = 'P0001'; end if;
  if v_session.details_completed_at is null and
     (v_session.first_viewed_at is null or v_session.first_viewed_at <= now() - interval '24 hours') then
    raise exception 'request_not_ready' using errcode = 'P0002';
  end if;
  v_answer_owner := coalesce(v_session.prospect_answer_token_hash = p_answer_token_hash, false);
  if exists (select 1 from public.prospect_requests
             where session_id = p_session_id and status = 'open'
               and requester_token_hash <> p_requester_token_hash)
     and not v_answer_owner then
    raise exception 'request_given' using errcode = 'P0001';
  end if;
  update public.prospect_requests set status = 'withdrawn'
  where session_id = p_session_id and status = 'open';
  insert into public.prospect_requests
    (session_id, kind, channel, contact_value, best_time, consent_version, requester_token_hash)
  values
    (p_session_id, p_kind, p_channel, p_contact_value, p_best_time, p_consent_version, p_requester_token_hash)
  returning * into v_request;
  -- A new explicit request counts as activity for the existing retention clock.
  update public.sessions set updated_at = now() where id = p_session_id;
  return v_request;
end $fn$;

create or replace function public.record_booking(
  p_uid             text,
  p_status          text,
  p_session_id      uuid,
  p_starts_at       timestamptz,
  p_email           text,
  p_name            text,
  p_rescheduled_from text
) returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session         uuid;
  v_old_status      text;
  v_linked          uuid;
  v_missing_session boolean;
  v_erased          boolean;
begin
  -- An unseen UID has no booking row to lock yet.
  perform pg_advisory_xact_lock(hashtextextended('booking:' || p_uid, 0));

  select id into v_session from public.sessions where id = p_session_id for share;
  -- A late delivery can arrive after the session and its bookings were deleted.
  v_missing_session := p_session_id is not null and v_session is null;

  -- A cancellation may omit the session metadata. Lock its stored session
  -- before the booking row, in the same order as delete_session.
  select session_id into v_linked
    from public.bookings
   where provider = 'cal.com' and provider_event_id = p_uid;
  if v_linked is distinct from v_session then
    perform 1 from public.sessions where id = v_linked for share;
  end if;

  select status, session_id into v_old_status, v_linked
    from public.bookings
   where provider = 'cal.com' and provider_event_id = p_uid
   for update;

  -- Check after the session and booking locks. An erasure might have committed
  -- while this delivery was waiting, including a cancellation with no session metadata.
  -- An erased UID may still be recorded (the rep keeps the slot), but never with PII.
  -- A reschedule of an erased booking is erased too, and a delivery whose session is
  -- already gone (with no booking row yet) is tombstoned, so a later update or
  -- cancellation without session metadata cannot attach the attendee either.
  v_erased := exists (
    select 1 from public.erased_booking_uids
     where uid_hash in (
       encode(sha256(convert_to(p_uid, 'UTF8')), 'hex'),
       encode(sha256(convert_to(coalesce(p_rescheduled_from, p_uid), 'UTF8')), 'hex')
     )
  );
  if v_missing_session and v_linked is null then v_erased := true; end if;
  if v_erased then
    insert into public.erased_booking_uids(uid_hash)
    values (encode(sha256(convert_to(p_uid, 'UTF8')), 'hex'))
    on conflict do nothing;
    v_missing_session := true;
    v_session := null;
    v_linked := null;
  end if;

  insert into public.bookings
    (session_id, provider, provider_event_id, prospect_email, prospect_name, starts_at, status)
  values
    (v_session, 'cal.com', p_uid,
     case when not v_missing_session then p_email end,
     case when not v_missing_session then p_name end,
     p_starts_at, p_status)
  on conflict (provider, provider_event_id) do update
     set status         = excluded.status,
         starts_at      = coalesce(excluded.starts_at, bookings.starts_at),
         prospect_email = case when (v_missing_session and bookings.session_id is null) or v_erased then null
                               else coalesce(excluded.prospect_email, bookings.prospect_email) end,
         prospect_name  = case when (v_missing_session and bookings.session_id is null) or v_erased then null
                               else coalesce(excluded.prospect_name, bookings.prospect_name) end,
         session_id     = case when v_erased then null else coalesce(bookings.session_id, excluded.session_id) end;

  -- The booking this one replaces keeps its row, marked rescheduled.
  if p_rescheduled_from is not null then
    update public.bookings
       set status = 'rescheduled'
     where provider = 'cal.com'
       and provider_event_id = p_rescheduled_from
       and status <> 'rescheduled';
  end if;

  v_linked := coalesce(v_linked, v_session);

  if v_old_status is distinct from p_status and v_linked is not null then
    insert into public.session_events(session_id, type, meta)
    values (v_linked,
            case when p_status = 'cancelled' then 'booking_cancelled' else 'booking_created' end,
            jsonb_build_object('uid', p_uid, 'starts_at', p_starts_at));
  end if;

  return case
    when v_old_status is null then 'created'
    when v_old_status is distinct from p_status then 'updated'
    else 'unchanged'
  end;
end $fn$;

create or replace function public.purge_expired_sessions(p_months int, p_now timestamptz default now())
returns int
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_ids uuid[];
  v_session record;
  v_count int := 0;
begin
  if p_months is null or p_months < 1 then
    raise exception 'retention must be at least one month';
  end if;

  -- An approved pilot request is an active access grant.
  delete from public.early_access_requests
   where approved_at is null
     and greatest(created_at, updated_at) < p_now - make_interval(months => 12);

  delete from public.bookings
   where session_id is null
     and coalesce(starts_at, created_at) < p_now - make_interval(months => 12);

  -- Collect bounded candidates and lock sessions before their dependent rows.
  select array_agg(candidate.id) into v_ids
    from (
      select s.id
        from public.sessions s
       where s.erasure_requested_at <= p_now - interval '168 hours'
          or (
            s.erasure_requested_at is null
            and greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
                < p_now - make_interval(months => p_months)
            and not exists (
              select 1 from public.bookings b
               where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
            )
          )
       order by s.erasure_requested_at asc nulls last, s.id
       for update of s skip locked
       limit 500
    ) candidate;

  -- Recheck bookings with a fresh snapshot after locking. Pending erasure takes
  -- priority over active bookings and the ordinary activity-based cutoff.
  for v_session in
    select s.id, s.user_id from public.sessions s
     where s.id = any(v_ids)
       and (s.erasure_requested_at is not null or not exists (
         select 1 from public.bookings b
          where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
       ))
     order by s.id
  loop
    if public.delete_session(v_session.id, v_session.user_id) then
      v_count := v_count + 1;
    end if;
  end loop;

  -- The lead foreign key also removes queued and completed notification jobs.
  delete from public.card_leads
   where greatest(created_at, consent_at) < p_now - make_interval(months => p_months);

  return v_count;
end $fn$;

-- While a removal is pending nothing new may be done with the prospect's details: no
-- follow-up drafts, no paid enrichment, no edits that queue it. Restore lifts all three.
-- Restore the previous definitions from 20260928090000, 20261021090000 and 20261208170000.
create or replace function public.queue_no_tap_followups(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count int;
begin
  insert into public.jobs(type, session_id, user_id)
  select 'followup', s.id, s.user_id
    from public.sessions s
   where s.status = 'active'
     and s.first_viewed_at is null
     and s.details_completed_at is not null
     and s.registered_at <  p_now - interval '24 hours'
     -- Not for sessions from long before this feature existed.
     and s.registered_at >= p_now - interval '30 days'
     and s.erasure_requested_at is null
     and not exists (select 1 from public.followup_drafts d where d.session_id = s.id)
  on conflict do nothing;

  get diagnostics v_count = row_count;
  return v_count;
end $fn$;

create or replace function public.enrichment_snapshot(p_session_id uuid)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object(
    'session', jsonb_build_object(
      'id',               s.id,
      'user_id',          s.user_id,
      'status',           s.status,
      'details_revision', s.details_revision,
      'prospect_name',    s.prospect_name,
      'prospect_company', s.prospect_company,
      'prospect_email',   s.prospect_email,
      'prospect_website', s.prospect_website,
      'niche',            s.niche,
      'problems',         to_jsonb(s.problems),
      'custom_problems',  s.custom_problems,
      'memorable_info',   s.memorable_info,
      'pitch_guidance',   s.pitch_guidance
    ),
    'rep', (select jsonb_build_object('full_name', p.full_name, 'title', p.title,
                                      'language', p.language,
                                      'pitch_tone', p.pitch_tone,
                                      'pitch_hook', p.pitch_hook,
                                      'pitch_avoid', p.pitch_avoid,
                                      'booking_url', p.booking_url,
                                      'linkedin_url', p.linkedin_url)
              from public.profiles p where p.id = s.user_id),
    'business', (select jsonb_build_object(
                          'company_name', b.company_name,
                          'tagline',      b.tagline,
                          'website',      b.website,
                          'services',     to_jsonb(b.services),
                          'pricing',      b.pricing)
                   from public.business_profiles b where b.user_id = s.user_id),
    'knowledge', (select coalesce(jsonb_agg(jsonb_build_object('topic', k.topic, 'content', k.content)
                                            order by k.topic, k.created_at), '[]'::jsonb)
                    from public.knowledge_base k where k.user_id = s.user_id),
    'event', (select jsonb_build_object('name', e.name) from public.events e where e.id = s.event_id)
  )
  from public.sessions s
  where s.id = p_session_id and s.erasure_requested_at is null;
$fn$;

create or replace function public.save_session_details(
  p_session_id uuid,
  p_user_id    uuid,
  p_details    jsonb,
  p_enqueue    boolean default true
) returns public.sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  update public.sessions s
     set prospect_name    = nullif(p_details->>'prospect_name', ''),
         prospect_company = nullif(p_details->>'prospect_company', ''),
         prospect_email   = nullif(p_details->>'prospect_email', ''),
         prospect_phone   = nullif(p_details->>'prospect_phone', ''),
         linkedin_url     = nullif(p_details->>'linkedin_url', ''),
         niche            = nullif(p_details->>'niche', ''),
         problems         = case
                              when jsonb_array_length(coalesce(p_details->'problems', '[]'::jsonb)) > 0
                                then array(select jsonb_array_elements_text(p_details->'problems'))
                              when s.details_completed_at is null
                                then coalesce(s.prospect_picked_problems, '{}')
                              else '{}'::text[]
                            end,
         custom_problems  = nullif(p_details->>'custom_problems', ''),
         memorable_info   = nullif(p_details->>'memorable_info', ''),
         prospect_website = nullif(p_details->>'prospect_website', ''),
         details_revision      = s.details_revision + 1,
         details_completed_at  = now(),
         -- Over budget: a pitch that already exists stays only while the name and company it
         -- was written for are unchanged; otherwise it would describe the wrong person, so
         -- the template shows.
         enrichment_status     = case when p_enqueue then 'queued'
                                      when s.enrichment_status = 'completed'
                                       and s.prospect_name    is not distinct from nullif(p_details->>'prospect_name', '')
                                       and s.prospect_company is not distinct from nullif(p_details->>'prospect_company', '')
                                        then 'completed'
                                      else 'failed' end,
         enrichment_last_error = case when p_enqueue then null
                                      when s.enrichment_status = 'completed'
                                       and s.prospect_name    is not distinct from nullif(p_details->>'prospect_name', '')
                                       and s.prospect_company is not distinct from nullif(p_details->>'prospect_company', '')
                                        then s.enrichment_last_error
                                      else 'daily_budget' end
   where s.id = p_session_id
     and s.user_id = p_user_id
     and s.status = 'active'
     and s.erasure_requested_at is null
  returning * into v_session;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  insert into public.session_events(session_id, type)
  values (p_session_id, 'details_saved');

  if p_enqueue then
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
       set status = 'dead', last_error = 'daily_budget'
     where session_id = p_session_id and type = 'enrich' and status = 'queued';
  end if;

  return v_session;
end $fn$;
