-- Rollback: stop the new app and workers first. Keep this migration and the compatible
-- build that serves /c/ lead pages while any mailed links must work. To retire those
-- links, restore the prior definitions of autopilot_facts (20261224100000),
-- save_page_contact (20261224130000), prospect_remove_session and void_session (20261210023358),
-- restore_prospect_removal (20261209097000),
-- ops_card_stock (20261114090000), and replace_prospect_request (20261210110000).
-- Restore delete_session (20261210023358) and drop lead_followup_offer and
-- ensure_lead_page. Archive separate card contacts before deleting lead_page
-- cards, then drop the lead-page columns and their constraints/index.
set lock_timeout = '5s';

alter table public.cards
  add column lead_page boolean not null default false,
  add column lead_page_session_id uuid unique references public.sessions(id) on delete set null,
  add constraint lead_page_is_digital check (
    case when not lead_page then lead_page_session_id is null else
      screen_issued_at is null and batch_id is null and tag_uid is null
      and written_at is null and verified_at is null and status <> 'available'
      and code ~ '^[0-9A-F]{32}$'
    end
  );

create function public.ensure_lead_page(p_session_id uuid, p_user_id uuid)
returns text language plpgsql set search_path = public, pg_temp as $fn$
declare
  s public.sessions;
  page_code text;
begin
  perform public.lock_session_tree(p_session_id);
  select * into s from public.sessions
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null
      and (details_revision > 0 or details_completed_at is not null)
      and not exists (
        select 1 from public.cards c where c.id = card_id and c.prospect_details_removed
      )
      and (nullif(btrim(concat_ws(' ', prospect_name, prospect_company, prospect_email,
        prospect_phone, prospect_website, linkedin_url, memorable_info, custom_problems,
        array_to_string(problems, ' '), prospect_submitted_email, prospect_submitted_phone)), '') is not null)
    for update;
  if not found then return null; end if;

  select case when status <> 'voided' and not prospect_details_removed then code end
    into page_code from public.cards where lead_page_session_id = s.id;
  if found then return page_code; end if;

  loop
    insert into public.cards(user_id, code, status, lead_page, lead_page_session_id)
      values (s.user_id, upper(replace(gen_random_uuid()::text, '-', '')), 'assigned', true, s.id)
      on conflict (code) do nothing returning code into page_code;
    exit when found;
  end loop;
  return page_code;
end $fn$;

-- Only the rep's published offer fields enter a follow-up. The typed topic is used
-- for the exact match here so it never has to be returned to the worker.
-- Keep the fallback rule in sync with wrongForSales (the same cases exercise both).
create function public.lead_followup_offer(p_session_id uuid, p_user_id uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $fn$
  select jsonb_build_object('headline', o.headline, 'price', o.price,
    'example', o.resource_url, 'steps', o.checks)
  from public.sessions s
  cross join lateral (
    select p.* from public.playbook_entries p
    left join lateral (
      select min(n) as priority
      from unnest(s.problems || array[s.custom_problems]) with ordinality as topics(topic, n)
      where lower(regexp_replace(topic, '^[[:space:]]+|[[:space:]]+$', '', 'g')) = lower(btrim(p.problem))
    ) match on true
    where p.user_id = s.user_id and nullif(btrim(p.headline), '') is not null
      and (match.priority is not null or (p.is_default
        and coalesce(s.custom_problems, '') !~* '^[[:space:]]*(investor|networking|introduction)[[:space:]]*:'
        and not exists (
          select 1 from unnest(s.problems || array[s.custom_problems]) as topics(topic)
          where topic ~* '\m(investors?|investing|investment|fundrais\w*|job (seek\w*|search|hunt)|looking for (a job|work|a new role)|seeking (a job|employment)|personal|friends?|family)\M'
             or topic ~* '^[[:space:]]*(social|job)[[:space:]]*:'
        )))
    order by match.priority nulls last, p.created_at, p.id
    limit 1
  ) o
  where s.id = p_session_id and s.user_id = p_user_id
    and s.status = 'active' and s.erasure_requested_at is null;
$fn$;

revoke execute on function public.ensure_lead_page(uuid, uuid),
  public.lead_followup_offer(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ensure_lead_page(uuid, uuid),
  public.lead_followup_offer(uuid, uuid) to service_role;

create or replace function public.ops_card_stock()
returns table(user_id uuid, in_stock bigint, handed_out bigint, lost bigint,
  needs_writing bigint, needs_verifying bigint, screen_issued bigint)
language sql stable security definer set search_path = public, pg_temp as $fn$
  select user_id,
    count(*) filter (where screen_issued_at is null and status = 'available'),
    count(*) filter (where screen_issued_at is null and status = 'assigned'),
    count(*) filter (where screen_issued_at is null and status = 'voided'),
    count(*) filter (where screen_issued_at is null and status = 'available' and written_at is null and verified_at is null),
    count(*) filter (where screen_issued_at is null and status = 'available' and written_at is not null and verified_at is null),
    count(*) filter (where screen_issued_at is not null)
  from public.cards where not lead_page group by user_id;
$fn$;

create or replace function public.save_page_contact(
  p_code text, p_user_id uuid, p_session_id uuid, p_answer_token_hash text,
  p_visit_token_hash text, p_requester_token_hash text, p_screen boolean,
  p_contact_value text, p_consent_version text, p_notify boolean,
  p_kind text, p_channel text, p_best_time text, p_separate jsonb
) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $fn$
declare
  c public.cards;
  s public.sessions;
  proven boolean := false;
  outcome text;
  lead uuid;
begin
  select * into c from public.cards where code = p_code and user_id = p_user_id;
  if not found then return '{"status":"gone"}'; end if;
  if c.lead_page then
    if p_session_id is null or p_session_id is distinct from c.lead_page_session_id or p_screen then
      return '{"status":"gone"}';
    end if;
    -- The physical card (if attached) comes before the session lock on all its writes.
    perform public.lock_session_tree(p_session_id);
  else
    perform public.lock_card(c.id);
  end if;
  if p_session_id is not null then
    perform public.lock_session(p_session_id);
    select * into s from public.sessions where id = p_session_id and (card_id = c.id or id = c.lead_page_session_id)
      and user_id = p_user_id and status = 'active' and erasure_requested_at is null for update;
    if not found then return '{"status":"gone"}'; end if;
    proven := public.prospect_contact_claim(s.id, p_user_id, p_answer_token_hash,
      p_visit_token_hash, p_requester_token_hash, p_screen) in ('owner', 'open')
      or exists (select 1 from public.prospect_requests where session_id = s.id
        and requester_token_hash = p_requester_token_hash and status = 'open');
  end if;
  perform 1 from public.cards where id = c.id and user_id = p_user_id
    and not prospect_details_removed for update;
  if not found then return '{"status":"gone"}'; end if;

  if p_separate is not null then proven := false; end if;
  if proven and p_kind is not null then
    return to_jsonb(public.replace_prospect_request(s.id, p_kind, p_channel, p_contact_value,
      p_best_time, p_consent_version, p_requester_token_hash, p_answer_token_hash));
  elsif proven then
    outcome := public.save_prospect_contact(s.id, p_user_id, p_answer_token_hash,
      p_visit_token_hash, p_requester_token_hash, p_screen, p_contact_value, null, '[]',
      p_consent_version, 'prospect_page', null);
    if outcome <> 'details_needed' then return jsonb_build_object('status', outcome, 'consent_at', now()); end if;
  end if;

  -- A standalone card lead needs an email. Other channels continue via the share form.
  if p_channel <> 'email' then return '{"status":"details_needed"}'; end if;
  insert into public.card_leads(user_id, card_id, name, phone, company, email, consent_version,
    visitor_token_hash, source_session_id, card_unverified, note)
  values (p_user_id, c.id, coalesce(p_separate->>'name','Card visitor'),
    p_separate->>'phone', p_separate->>'company', lower(p_contact_value), p_consent_version,
    p_answer_token_hash, p_session_id, c.status = 'available' and c.written_at is not null and c.verified_at is null,
    case when p_kind is not null then concat_ws(' ', 'Email requested.', p_best_time) else p_separate->>'note' end)
  on conflict (card_id, email) do nothing returning id into lead;
  if lead is not null and p_notify then
    insert into public.jobs(type, user_id, lead_id) values ('notify_card_lead', p_user_id, lead);
  end if;
  return jsonb_build_object('status', 'separate', 'id', lead);
end $fn$;

create or replace function public.prospect_remove_session(
  p_session_id uuid, p_user_id uuid, p_proof text, p_visitor_token_hash text default null
) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);
  -- The immediate proofs go on to delete_session, which takes the bookings lock: take it now,
  -- before the session row lock below, as the rule requires.
  if p_proof <> 'first_visit' then perform public.lock_bookings(); end if;
  -- Only the card's live session: a voided or released one no longer owns the card, which may
  -- already carry another prospect's session.
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active' and (card_id is not null or exists (
     select 1 from public.cards where lead_page_session_id = p_session_id
   )) for update;
  if not found then return false; end if;

  if p_proof = 'first_visit' and v_session.erasure_requested_at is not null then
    return true; -- A retry neither creates another notice nor restarts the clock.
  end if;

  update public.cards set prospect_details_removed = true
   where id = v_session.card_id or lead_page_session_id = v_session.id;
  -- The visitor's own leads follow the session from now on, even after a restore clears the hash.
  if p_visitor_token_hash is not null then
    update public.card_leads set session_id = p_session_id
     where (card_id = v_session.card_id or card_id = (
       select id from public.cards where lead_page_session_id = p_session_id
     )) and visitor_token_hash = p_visitor_token_hash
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
    -- A queued enrichment would only pay for, then fail on, a session nobody may read; cancel it
    -- (the trigger ignores a session pending removal). A running one finishes or fails on its own.
    -- Restore queues a new one. 'dead' is what void_session uses; queue_stats ignores it.
    update public.jobs set status = 'dead', last_error = 'removal_requested'
     where session_id = p_session_id and type = 'enrich' and status = 'queued';
    return true;
  end if;

  return public.delete_session(p_session_id, p_user_id);
end $fn$;

create or replace function public.void_session(
  p_session_id uuid,
  p_user_id    uuid
) returns public.sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);

  update public.sessions
     set status = 'voided'
   where id = p_session_id and user_id = p_user_id and status = 'active'
     and erasure_requested_at is null
  returning * into v_session;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  update public.cards set status = 'voided'
   where id = v_session.card_id or lead_page_session_id = v_session.id;

  -- Any pending enrichment for a voided session is pointless work.
  update public.jobs
     set status = 'dead', last_error = 'session_voided'
   where session_id = p_session_id and status in ('queued','running');

  insert into public.session_events(session_id, type)
  values (p_session_id, 'voided');

  return v_session;
end $fn$;

create or replace function public.restore_prospect_removal(p_removal_id uuid, p_user_id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_requeue boolean;
begin
  select s.id into v_session.id
    from public.sessions s
    join public.prospect_removals r on r.session_id = s.id
   where r.id = p_removal_id and r.user_id = p_user_id;
  if not found then return false; end if;
  perform public.lock_session_tree(v_session.id);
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

  -- Enrichment that was queued or running when the removal came may have been cancelled or
  -- failed on the hidden session: queue it again unless one is still queued or running.
  v_requeue := v_session.enrichment_status in ('queued', 'processing')
    and v_session.details_completed_at is not null
    and not exists (select 1 from public.jobs
                     where session_id = v_session.id and type = 'enrich'
                       and status in ('queued', 'running'));
  update public.sessions
     set erasure_requested_at = null,
         enrichment_status = case when v_requeue then 'queued' else enrichment_status end
   where id = v_session.id;
  if v_requeue then
    insert into public.jobs(type, session_id, user_id, payload)
    values ('enrich', v_session.id, v_session.user_id,
            jsonb_build_object('details_revision', v_session.details_revision))
    on conflict (session_id, type) where status in ('queued', 'running') do nothing;
  end if;
  update public.cards set prospect_details_removed = false
   where id = v_session.card_id or lead_page_session_id = v_session.id;
  return true;
end $fn$;


create or replace function public.delete_session(p_session_id uuid, p_user_id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_visitor_hash text;
  v_uids text[];
  v_chain text[];
begin
  -- The card's advisory lock before any row lock: the one point every path shares.
  perform public.lock_session_tree(p_session_id);
  perform public.lock_bookings();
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
  -- Replacements of these bookings that arrived before their session was known are still
  -- unlinked: scrub them and tombstone their UIDs too, along the whole chain.
  select coalesce(array_agg(provider_event_id), '{}') into v_uids
    from public.bookings where session_id = p_session_id and provider = 'cal.com';
  if cardinality(v_uids) > 0 then
    select coalesce(array_agg(uid), '{}') into v_chain from (
      with recursive chain(uid) as (
        select b.provider_event_id from public.bookings b
         where b.provider = 'cal.com' and b.rescheduled_from_uid = any(v_uids)
        union
        select b.provider_event_id from public.bookings b join chain c
          on b.rescheduled_from_uid = c.uid and b.provider = 'cal.com'
      ) select uid from chain
    ) c;
    insert into public.erased_booking_uids(uid_hash)
    select encode(sha256(convert_to(u, 'UTF8')), 'hex') from unnest(v_chain) u
    on conflict do nothing;
    update public.bookings set prospect_email = null, prospect_name = null, session_id = null
     where provider = 'cal.com' and provider_event_id = any(v_chain) and session_id is distinct from p_session_id;
  end if;
  delete from public.bookings where session_id = p_session_id;

  update public.prospect_removals
     set status = 'erased', session_id = null, visitor_token_hash = null
   where session_id = p_session_id;
  -- Erase this prospect's shares through their digital page. Unrelated contacts
  -- from a forwarded link keep their own consent and removal controls.
  delete from public.card_leads l using public.cards c
    where c.lead_page_session_id = p_session_id and l.card_id = c.id
      and l.visitor_token_hash in (
        v_session.prospect_visit_token_hash, v_session.prospect_answer_token_hash, v_visitor_hash
      );
  update public.cards set status = 'voided'
    where lead_page_session_id = p_session_id;
  -- Chat, events, drafts, ratings, requests and jobs cascade.
  delete from public.sessions where id = p_session_id;
  return true;
end $fn$;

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
  v_prefs jsonb;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions
  where id = p_session_id and status = 'active' and erasure_requested_at is null for update;
  if not found then raise exception 'request_not_ready' using errcode = 'P0002'; end if;
  select followup_prefs into v_prefs from public.profiles where id = v_session.user_id for share;
  if not (coalesce(v_prefs -> 'channels', '["linkedin", "whatsapp", "email"]'::jsonb)
          @> to_jsonb(p_channel)) then
    raise exception 'channel_not_offered' using errcode = 'P0001';
  end if;
  if v_session.followup_outcome in ('dropped', 'replied') or exists (
    select 1 from public.bookings where session_id = p_session_id
    and status in ('confirmed', 'rescheduled')
  ) then raise exception 'request_closed' using errcode = 'P0001'; end if;
  if v_session.details_completed_at is null
     and not exists (select 1 from public.cards where lead_page_session_id = p_session_id)
     and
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

create or replace function public.autopilot_facts(p_session_id uuid, p_user_id uuid, p_kind text)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with s as (
    select lead.*, public.autopilot_rep_email(lead) as rep_email
    from public.sessions lead where id = p_session_id and user_id = p_user_id
  ), addresses as (
    select array_remove(array[
             public.autopilot_address_hash(p_user_id, s.rep_email),
             public.autopilot_address_hash(p_user_id, s.prospect_submitted_email)], null) as hashes,
           array_remove(array[lower(s.rep_email),
                              nullif(lower(btrim(s.prospect_submitted_email)), '')], null) as emails
      from s
  ), same_address as (
    select o.id, o.followup_outcome
      from s cross join addresses a
      join public.sessions o on o.user_id = p_user_id
     where o.id <> s.id and o.status = 'active' and o.erasure_requested_at is null
       and (lower(public.autopilot_rep_email(o)) = any(a.emails)
            or lower(btrim(o.prospect_submitted_email)) = any(a.emails))
  ), facts as (
  select jsonb_build_object(
    'session', jsonb_build_object(
      'id', s.id, 'user_id', s.user_id, 'status', s.status,
      'erasure_requested_at', s.erasure_requested_at,
      'registered_at', s.registered_at,
      'details_revision', s.details_revision,
      'details_completed_at', s.details_completed_at,
      'prospect_name', s.prospect_name,
      'prospect_company', s.prospect_company,
      'prospect_email', s.rep_email,
      -- rep_email only falls back to an accepted finder result.
      'rep_email_reviewed', case when nullif(btrim(s.prospect_email), '') is not null
                           then s.capture_email_reviewed else s.rep_email is not null end,
      'capture_email_shared', s.capture_email_shared_at is not null,
      'prospect_submitted_email', s.prospect_submitted_email,
      'email_copy_only', coalesce(consent.version = 'offer-copy-2026-12-24', false),
      'prospect_consent_at', case when consent.version is distinct from 'offer-copy-2026-12-24'
                                  then s.prospect_consent_at end,
      'callback_requested', nullif(btrim(s.prospect_submitted_email), '') is not null
        and coalesce(consent.source = 'prospect_page' and consent.version = 'offer-reply-2026-12-24', false),
      'prospect_website', s.prospect_website,
      'problems', to_jsonb(s.problems),
      'has_typed_conversation', nullif(btrim(s.custom_problems), '') is not null,
      'enrichment_status', s.enrichment_status,
      'generated_pitch', s.generated_pitch,
      'rep_pitch', s.rep_pitch,
      'pitch_approved_revision', s.pitch_approved_revision,
      'followup_sent_at', s.followup_sent_at,
      'followup_outcome', s.followup_outcome),
    'booked', exists (select 1 from public.bookings b
                       where b.status in ('confirmed', 'rescheduled')
                         and (b.session_id = s.id or b.session_id in (select id from same_address))),
    'asked', exists (select 1 from public.prospect_requests r
                      where r.status in ('open', 'done')
                        and (r.session_id = s.id or r.session_id in (select id from same_address)))
             or exists (select 1 from same_address where followup_outcome = 'replied'),
    'do_not_contact', (select d.reason from public.do_not_contact d
                        where d.user_id = p_user_id and d.address_hash = any(a.hashes)
                        order by d.reason desc limit 1),
    'handed_off', exists (
      select 1 from public.followup_events e
       where e.session_id = s.id and e.kind = 'handed_off'
         and not exists (select 1 from public.followup_events n where n.handoff_id = e.id and n.kind = 'not_sent')),
    'earlier_contact', exists (
        select 1 from public.autopilot_sends o
         where o.user_id = p_user_id and o.session_id <> s.id and o.to_hash = any(a.hashes)
           and (o.state in ('sending', 'sent')
                or (o.dispatched_at is not null and o.sending_at is not null)))
      or exists (
        select 1 from public.sessions o
         where o.user_id = p_user_id and o.id <> s.id
           and (o.followup_sent_at is not null or o.followup_outcome is not null
                or exists (select 1 from public.bookings b where b.session_id = o.id
                             and b.status in ('confirmed', 'rescheduled')))
           and (lower(public.autopilot_rep_email(o)) = any(a.emails)
                or lower(btrim(o.prospect_submitted_email)) = any(a.emails))),
    'offer', public.lead_followup_offer(s.id, p_user_id),
    'card', (select jsonb_build_object('code', c.code, 'status', c.status,
                      'written_at', c.written_at, 'verified_at', c.verified_at,
                      'screen_issued_at', c.screen_issued_at,
                      'lead_page', c.lead_page,
                      'prospect_details_removed', c.prospect_details_removed)
               from public.cards c
               where c.lead_page_session_id = s.id or c.id = s.card_id
               order by (c.lead_page_session_id is not null) desc limit 1),
    'event_name', (select e.name from public.events e where e.id = s.event_id),
    'rep', (select jsonb_build_object('full_name', p.full_name, 'title', p.title,
                     'linkedin_url', p.linkedin_url, 'booking_url', p.booking_url,
                     'timezone', p.timezone, 'review_before_live', p.review_before_live)
              from public.profiles p where p.id = p_user_id),
    'business_name', (select b.company_name from public.business_profiles b where b.user_id = p_user_id),
    'settings', (select jsonb_build_object('enabled', t.enabled, 'enabled_at', t.enabled_at,
                          'send_minute', t.send_minute, 'approved_count', t.approved_count,
                          'paused_at', t.paused_at)
                   from public.autopilot_settings t where t.user_id = p_user_id),
    'mailbox', (select jsonb_build_object('id', m.connection_id, 'provider', m.provider,
                         'address', m.address, 'status', m.status)
                  from public.mailbox_connections m where m.user_id = p_user_id),
    'send', (select to_jsonb(x) from public.autopilot_sends x
              where x.session_id = s.id and x.kind = p_kind),
    'first', case when p_kind = 'nudge' then
               (select to_jsonb(x) from public.autopilot_sends x
                 where x.session_id = s.id and x.kind = 'first') end
  ) as data
  from s cross join addresses a
  -- A phone-only save keeps the old email. It cannot change what that address was given for.
  left join lateral (
    select e.meta->>'source' as source, e.meta->>'consent_version' as version
      from public.session_events e
     where e.session_id = s.id and e.type = 'contact_captured'
       and e.occurred_at <= s.prospect_consent_at
       and e.meta->>'email_supplied' is distinct from 'false'
     order by e.occurred_at desc, e.id desc limit 1
  ) consent on true
  )
  select data || jsonb_build_object(
    'send_snapshot', encode(sha256(convert_to((data - 'send')::text, 'UTF8')), 'hex'))
    from facts;
$fn$;
