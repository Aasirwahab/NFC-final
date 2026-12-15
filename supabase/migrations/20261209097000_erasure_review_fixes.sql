set local lock_timeout = '5s';

-- Review fixes for the erasure work (20261209094000 to 20261209096000). It replaces
-- functions, adds lock helpers, and adds one nullable column (bookings.rescheduled_from_uid). To roll back, restore the definitions in
-- 20261209095000 (record_booking, save_card_lead, purge_expired_sessions), 20261209096000
-- (rate_pitch, mark_followup_sent) and 20261021110000 (answer_chat_question),
-- and: drop function public.dismiss_chat_question(bigint, uuid);
-- drop function public.purge_backlog_exists(int, timestamptz);
-- drop function public.lock_card(uuid), public.lock_session(uuid), public.lock_bookings(), public.try_lock_card(uuid),
--   public.try_lock_session(uuid), public.lock_session_tree(uuid); drop function public.record_chat_unanswered(uuid, text);
-- drop index if exists public.bookings_rescheduled_from;
-- alter table public.bookings drop column rescheduled_from_uid, drop column legacy_unlinked;
-- drop function public.card_id_for_code(text);
-- Also restored from their own files: jobs_sync_enrichment (20261208170000),
-- enable_review_before_live (20261209090000), claim_chat_response (20260922093000).
-- legacy_unlinked marks the unlinked bookings existing when this file ran (the UPDATE below holds
-- row locks on them until commit).
-- (the 3-argument purge_expired_sessions is dropped and the 2-argument one restored from 20261209095000).
-- Also restored from their own files: delete_session, prospect_remove_session,
-- restore_prospect_removal (20261209095000), release_card, void_session (20261209096000),
-- register_card (20260921000600), complete_enrichment (20260922090000), record_chat_turn
-- (20260922093000), record_assistant_turn (20261114100000), save_followup_draft (20260928090000),
-- restart_job, yield_job, fail_job, reap_jobs (20261208170000).
--
-- THE LOCK RULE. Every function that writes prospect data or changes a card or session takes,
-- in this order and nothing before it:
--   (1) lock_card(card_id), the card's advisory lock, if a card is involved;
--   (2) lock_session(session_id), the session's advisory lock;
--   (2b) lock_bookings(), only for code that writes bookings rows (Cal.com deliveries, erasure,
--        purge): one lock for all of them, so booking rows never form a cycle;
-- and only then row locks (FOR UPDATE / FOR SHARE) and writes. Having the locks, it re-reads
-- and rechecks erasure_requested_at and status. Where only a session id is known, the card id is
-- read without a lock first (a session's card never changes), then locked, then the session.
-- The advisory locks are transaction-scoped. Purge is the one exception to blocking: it holds
-- other locks while it works, so it only ever TRIES the card and session locks and skips a
-- busy candidate (retried at the next run). The rule is checked by a test that scans every
-- writer's definition (tests/integration/erasure-review-fixes.test.ts).

alter table public.bookings add column rescheduled_from_uid text;
-- Marks the unlinked bookings that already exist now. They predate rescheduled_from_uid, so no
-- chain can be followed for them; purge scrubs them once their meeting is a week past.
-- New rows default to false and are covered by the chain backstop instead.
alter table public.bookings add column legacy_unlinked boolean not null default false;
update public.bookings set legacy_unlinked = true where session_id is null;
-- The index on it is built separately, concurrently: 20261209097500_bookings_rescheduled_index.sql.

create function public.lock_card(p_card_id uuid) returns void
language plpgsql set search_path = public, pg_temp
as $fn$ begin
  if p_card_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('card:' || p_card_id::text, 0));
  end if;
end $fn$;
create function public.lock_session(p_session_id uuid) returns void
language plpgsql set search_path = public, pg_temp
as $fn$ begin
  if p_session_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('session:' || p_session_id::text, 0));
  end if;
end $fn$;
create function public.lock_bookings() returns void
language plpgsql set search_path = public, pg_temp
as $fn$ begin perform pg_advisory_xact_lock(hashtextextended('bookings', 0)); end $fn$;
create function public.try_lock_card(p_card_id uuid) returns boolean
language plpgsql set search_path = public, pg_temp
as $fn$ begin
  return p_card_id is null or pg_try_advisory_xact_lock(hashtextextended('card:' || p_card_id::text, 0));
end $fn$;
create function public.try_lock_session(p_session_id uuid) returns boolean
language plpgsql set search_path = public, pg_temp
as $fn$ begin
  return p_session_id is null or pg_try_advisory_xact_lock(hashtextextended('session:' || p_session_id::text, 0));
end $fn$;
-- Steps (1) and (2) from a session id alone.
-- The card id for a code, or card_not_found: callers lock it before touching the card row,
-- so a code that finds nothing must stop here, never fall through to an unlocked row lock.
create function public.card_id_for_code(p_code text) returns uuid
language plpgsql set search_path = public, pg_temp
as $fn$
declare
  v_id uuid;
begin
  select id into v_id from public.cards where code = p_code;
  if not found then raise exception 'card_not_found' using errcode = 'P0002'; end if;
  return v_id;
end $fn$;
revoke execute on function public.card_id_for_code(text) from public, anon, authenticated;
grant execute on function public.card_id_for_code(text) to service_role;

create function public.lock_session_tree(p_session_id uuid) returns void
language plpgsql set search_path = public, pg_temp
as $fn$
declare
  v_card uuid;
begin
  select card_id into v_card from public.sessions where id = p_session_id;
  if found then
    perform public.lock_card(v_card);
    perform public.lock_session(p_session_id);
  end if;
end $fn$;
revoke execute on function public.lock_card(uuid), public.lock_session(uuid), public.lock_bookings(),
  public.try_lock_card(uuid), public.try_lock_session(uuid), public.lock_session_tree(uuid)
  from public, anon, authenticated;
grant execute on function public.lock_card(uuid), public.lock_session(uuid), public.lock_bookings(),
  public.try_lock_card(uuid), public.try_lock_session(uuid), public.lock_session_tree(uuid)
  to service_role;

-- 1. A reschedule inherits its predecessor's session link, under the predecessor's session
--    lock, so an erasure that wins leaves nothing behind and one that loses deletes both rows.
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
  v_pred            uuid;
  v_missing_session boolean;
  v_erased          boolean;
  v_chain           text[];
  v_rec             record;
begin
  -- Locks first (the rule): every session this delivery can touch, in (card, session) order:
  -- the one it names, the one its UID is already linked to, and its predecessor's.
  for v_rec in
    select s.card_id, s.id from public.sessions s
     where s.id in (
       p_session_id,
       (select session_id from public.bookings where provider = 'cal.com' and provider_event_id = p_uid),
       (select session_id from public.bookings where provider = 'cal.com' and provider_event_id = p_rescheduled_from)
     )
     order by s.card_id, s.id
  loop
    perform public.lock_card(v_rec.card_id);
    perform public.lock_session(v_rec.id);
  end loop;
  perform public.lock_bookings();

  select id into v_session from public.sessions where id = p_session_id for share;
  -- A late delivery can arrive after the session and its bookings were deleted.
  v_missing_session := p_session_id is not null and v_session is null;

  -- A reschedule arrives under a new UID and may carry no session metadata. The booking it
  -- replaces knows the session, which is locked above.
  if p_rescheduled_from is not null then
    select s.id into v_pred
      from public.bookings b join public.sessions s on s.id = b.session_id
     where b.provider = 'cal.com' and b.provider_event_id = p_rescheduled_from;
  end if;

  select status, session_id into v_old_status, v_linked
    from public.bookings
   where provider = 'cal.com' and provider_event_id = p_uid
   for update;

  if v_session is null and not v_missing_session and v_linked is null then
    v_session := v_pred;
  end if;

  -- Check after the session and booking locks. An erasure might have committed while this
  -- delivery waited: it tombstones both the erased booking's UID and, through the lock above,
  -- a reschedule of it. An erased UID may still be recorded (the rep keeps the slot), never
  -- with PII.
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
    (session_id, provider, provider_event_id, prospect_email, prospect_name, starts_at, status,
     rescheduled_from_uid)
  values
    (v_session, 'cal.com', p_uid,
     case when not v_missing_session then p_email end,
     case when not v_missing_session then p_name end,
     p_starts_at, p_status, p_rescheduled_from)
  on conflict (provider, provider_event_id) do update
     set status         = excluded.status,
         rescheduled_from_uid = coalesce(bookings.rescheduled_from_uid, excluded.rescheduled_from_uid),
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

  -- Replacements that arrived before this booking was recorded point at it by UID and are
  -- still unlinked. Follow them, and their own replacements, to this session; if this booking
  -- was erased, they were too.
  select coalesce(array_agg(uid), '{}') into v_chain from (
    with recursive chain(uid) as (
      select b.provider_event_id from public.bookings b
       where b.provider = 'cal.com' and b.rescheduled_from_uid = p_uid and b.session_id is null
      union
      select b.provider_event_id from public.bookings b join chain c
        on b.rescheduled_from_uid = c.uid and b.provider = 'cal.com' and b.session_id is null
    ) select uid from chain
  ) c;
  if cardinality(v_chain) > 0 then
    if v_erased then
      insert into public.erased_booking_uids(uid_hash)
      select encode(sha256(convert_to(u, 'UTF8')), 'hex') from unnest(v_chain) u
      on conflict do nothing;
      update public.bookings set prospect_email = null, prospect_name = null
       where provider = 'cal.com' and provider_event_id = any(v_chain);
    elsif v_linked is not null then
      update public.bookings set session_id = v_linked
       where provider = 'cal.com' and provider_event_id = any(v_chain) and session_id is null;
    end if;
  end if;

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

-- 2. Setup's unanswered questions: hidden, unanswerable and undismissable with their session.
-- The authenticated role has no grant on chat_unanswered (T-017), so its policies are inert and
-- left as they are; every read and write goes through the service role and the functions below.

create or replace function public.answer_chat_question(
  p_id              bigint,
  p_user_id         uuid,
  p_public_question text,
  p_answer          text,
  p_topic           text default 'faq'
)
returns void
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_knowledge_id uuid;
  v_content text;
  v_session_id uuid;
begin
  if p_answer is null or btrim(p_answer) = '' then
    raise exception 'invalid_answer';
  end if;
  if p_public_question is null or btrim(p_public_question) = ''
     or char_length(p_public_question) > 300 then
    raise exception 'invalid_question';
  end if;
  if p_topic is null or p_topic not in ('services', 'pricing', 'faq', 'about', 'niche', 'timeline', 'proof') then
    raise exception 'invalid_topic';
  end if;

  -- The lock rule first: the question's session, then the per-topic serialization. A question
  -- from a session pending removal (or gone) is not answerable, so nothing derived from it
  -- reaches the shared knowledge.
  select session_id into v_session_id from public.chat_unanswered
   where id = p_id and user_id = p_user_id and resolved_at is null;
  if not found then raise exception 'question_not_found'; end if;
  perform public.lock_session_tree(v_session_id);

  -- Serialize answers even when the rep's first entry for this topic does not exist.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_topic, 0));
  perform 1 from public.sessions
   where id = v_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
   for share;
  if not found then raise exception 'question_not_found'; end if;

  perform 1 from public.chat_unanswered
   where id = p_id and user_id = p_user_id and resolved_at is null
   for update;
  if not found then raise exception 'question_not_found'; end if;

  select id, content into v_knowledge_id, v_content from public.knowledge_base
   where user_id = p_user_id and topic = p_topic and source = 'manual'
   order by created_at limit 1 for update;

  v_content := concat_ws(E'\n\n', nullif(btrim(v_content), ''), btrim(p_public_question) || E'\n' || btrim(p_answer));
  if char_length(v_content) > 20000 then raise exception 'knowledge_too_long'; end if;

  if v_knowledge_id is null then
    insert into public.knowledge_base(user_id, topic, content)
    values (p_user_id, p_topic, v_content);
  else
    update public.knowledge_base set content = v_content where id = v_knowledge_id;
  end if;

  update public.chat_unanswered set resolved_at = now() where id = p_id;
end $fn$;

create function public.dismiss_chat_question(p_id bigint, p_user_id uuid)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_session_id uuid;
begin
  select session_id into v_session_id from public.chat_unanswered
   where id = p_id and user_id = p_user_id and resolved_at is null;
  if not found then return false; end if;
  perform public.lock_session_tree(v_session_id);
  perform 1 from public.sessions
   where id = v_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
   for share;
  if not found then return false; end if;
  update public.chat_unanswered set resolved_at = now()
   where id = p_id and user_id = p_user_id and resolved_at is null;
  return found;
end $fn$;

revoke all on function public.dismiss_chat_question(bigint, uuid) from public, anon, authenticated;
grant execute on function public.dismiss_chat_question(bigint, uuid) to service_role;

-- 3. Purge: one at a time in the database, and a backlog check the cron can trust.
-- p_limit bounds one call (a statement-level bound by size, not by time: the cron picks a
-- small batch so one call stays short; lock_timeout limits each lock wait).
drop function public.purge_expired_sessions(int, timestamptz);
create function public.purge_expired_sessions(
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
          )
        )
     order by s.erasure_requested_at asc nulls last, s.id
     limit p_limit
  loop
    continue when not public.try_lock_card(v_cand.card_id);
    continue when not public.try_lock_session(v_cand.id);
    perform 1 from public.sessions where id = v_cand.id for update skip locked;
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
             )));
    if found and public.delete_session(v_session.id, v_session.user_id) then
      v_count := v_count + 1;
    end if;
  end loop;

  -- The lead foreign key also removes queued and completed notification jobs.
  delete from public.card_leads
   where greatest(created_at, consent_at) < p_now - make_interval(months => p_months);

  return v_count;
end $fn$;

revoke execute on function public.purge_expired_sessions(int, timestamptz, int) from public, anon, authenticated;
grant execute on function public.purge_expired_sessions(int, timestamptz, int) to service_role;

-- True while any session is still due for deletion, including one a worker held locked
-- during the batch (skipped, so not counted). The cron marks the day done only when false.
create function public.purge_backlog_exists(p_months int, p_now timestamptz default now())
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1 from public.sessions s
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
  );
$fn$;

revoke execute on function public.purge_backlog_exists(int, timestamptz) from public, anon, authenticated;
grant execute on function public.purge_backlog_exists(int, timestamptz) to service_role;

-- 4. save_card_lead: session first (the card's live one), then the card, then recheck both.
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
  -- The card's advisory lock first, as in removal, purge, release, void and registration:
  -- nothing below can then wait on a session that one of them already holds.
  perform public.lock_card(p_card_id);
  perform public.lock_session(id) from public.sessions
   where card_id = p_card_id and status = 'active' order by id;
  perform 1 from public.sessions where card_id = p_card_id and status = 'active' for share;

  -- Serialize with ops_reassign_card before checking the owner resolved by the route.
  select * into v_card from public.cards where id = p_card_id for update;
  if not found or v_card.user_id is distinct from p_expected_owner then
    raise exception 'card_owner_changed' using errcode = 'P0001';
  end if;

  if v_card.prospect_details_removed then
    raise exception 'card_removed' using errcode = 'P0002';
  end if;

  -- All locks held: choose the live session now (registration takes the advisory lock too, so
  -- none can appear between the lookups).
  select id into v_session_id from public.sessions
   where card_id = p_card_id and status = 'active'
     and (
       (prospect_visit_token_hash is null and prospect_answer_token_hash is null)
       or (p_visitor_token_hash is not null
           and p_visitor_token_hash in (prospect_visit_token_hash, prospect_answer_token_hash))
     )
   for share;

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

-- The 10-argument form for v0.2.2 callers: the locks first, then the same rules.
create or replace function public.save_card_lead(
  p_card_id uuid, p_expected_owner uuid, p_name text, p_email text, p_phone text,
  p_company text, p_note text, p_card_unverified boolean, p_consent_version text, p_notify boolean
) returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  perform public.lock_card(p_card_id);
  return public.save_card_lead(
    p_card_id, p_expected_owner, p_name, p_email, p_phone, p_company, p_note,
    p_card_unverified, p_consent_version, p_notify, null::text);
end $fn$;

-- 5. Writes that copy or stamp a session lock it first and check it is live.
create or replace function public.rate_pitch(
  p_session_id uuid,
  p_user_id    uuid,
  p_rating     smallint,
  p_reason     text
) returns public.pitch_ratings
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_row     public.pitch_ratings;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session
    from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active'
     and erasure_requested_at is null
   for share;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  if v_session.generated_pitch is null then
    raise exception 'nothing_to_rate' using errcode = 'P0001';
  end if;

  insert into public.pitch_ratings
    (session_id, user_id, pitch, model, prompt, rating, reason)
  values
    (p_session_id, p_user_id, v_session.generated_pitch, v_session.generated_pitch_model,
     v_session.generated_pitch_prompt, p_rating, nullif(btrim(p_reason), ''))
  on conflict (session_id, md5(pitch)) do update
     set rating   = excluded.rating,
         reason   = excluded.reason,
         rated_at = now()
  returning * into v_row;

  return v_row;
end $fn$;

create or replace function public.mark_followup_sent(p_session_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_updated int;
begin
  perform public.lock_session_tree(p_session_id);
  -- Lock first so the already-sent path is guarded like the first send.
  perform 1 from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
   for update;
  if not found then return false; end if;

  update public.sessions
     set followup_sent_at = now()
   where id = p_session_id
     and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
     and followup_sent_at is null
     and followup_outcome is null;

  get diagnostics v_updated = row_count;
  if v_updated = 1 then
    insert into public.session_events(session_id, type) values (p_session_id, 'followup_sent');
  end if;

  if exists (
    select 1 from public.sessions
     where id = p_session_id and user_id = p_user_id and status = 'active' and erasure_requested_at is null
       and followup_outcome is not null
  ) then
    raise exception 'followup_closed' using errcode = 'P0001';
  end if;

  -- Keep the draft row from the no-tap job in step, if there is one.
  update public.followup_drafts
     set sent_at = coalesce(sent_at, now())
   where session_id = p_session_id;

  return true;
end $fn$;

-- 6. Erasure paths take the card's advisory lock before any row lock.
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
  select card_id into v_session.card_id from public.sessions
   where id = p_session_id and user_id = p_user_id;
  if not found then return false; end if;
  perform public.lock_card(v_session.card_id);
  perform public.lock_session(p_session_id);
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
  -- Chat, events, drafts, ratings, requests and jobs cascade.
  delete from public.sessions where id = p_session_id;
  return true;
end $fn$;


create or replace function public.prospect_remove_session(
  p_session_id uuid, p_user_id uuid, p_proof text, p_visitor_token_hash text default null
) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  select card_id into v_session.card_id from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active';
  if not found then return false; end if;
  perform public.lock_card(v_session.card_id);
  perform public.lock_session(p_session_id);
  -- The immediate proofs go on to delete_session, which takes the bookings lock: take it now,
  -- before the session row lock below, as the rule requires.
  if p_proof <> 'first_visit' then perform public.lock_bookings(); end if;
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
    -- A queued enrichment would only pay for, then fail on, a session nobody may read; cancel it
    -- (the trigger ignores a session pending removal). A running one finishes or fails on its own.
    -- Restore queues a new one. 'dead' is what void_session uses; queue_stats ignores it.
    update public.jobs set status = 'dead', last_error = 'removal_requested'
     where session_id = p_session_id and type = 'enrich' and status = 'queued';
    return true;
  end if;

  return public.delete_session(p_session_id, p_user_id);
end $fn$;


create or replace function public.restore_prospect_removal(p_removal_id uuid, p_user_id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_requeue boolean;
begin
  select s.card_id, s.id into v_session.card_id, v_session.id
    from public.sessions s
    join public.prospect_removals r on r.session_id = s.id
   where r.id = p_removal_id and r.user_id = p_user_id;
  if not found then return false; end if;
  perform public.lock_card(v_session.card_id);
  perform public.lock_session(v_session.id);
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
  update public.cards set prospect_details_removed = false where id = v_session.card_id;
  return true;
end $fn$;


create or replace function public.release_card(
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
  select card_id into v_session.card_id from public.sessions
   where id = p_session_id and user_id = p_user_id;
  if found then
    perform public.lock_card(v_session.card_id);
    perform public.lock_session(p_session_id);
  end if;

  update public.sessions
     set status = 'voided'
   where id = p_session_id
     and user_id = p_user_id
     and status = 'active'
     and erasure_requested_at is null
     and details_completed_at is null
     and first_viewed_at is null
     and view_count = 0
  returning * into v_session;

  if not found then
    raise exception 'card_not_releasable' using errcode = 'P0002';
  end if;

  -- A card goes back to stock clean: the next session must never inherit a removal.
  update public.cards set status = 'available', prospect_details_removed = false
   where id = v_session.card_id;

  update public.jobs
     set status = 'dead', last_error = 'card_released'
   where session_id = p_session_id and status in ('queued','running');

  insert into public.session_events(session_id, type)
  values (p_session_id, 'released');

  return v_session;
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
  select card_id into v_session.card_id from public.sessions
   where id = p_session_id and user_id = p_user_id;
  if found then
    perform public.lock_card(v_session.card_id);
    perform public.lock_session(p_session_id);
  end if;

  update public.sessions
     set status = 'voided'
   where id = p_session_id and user_id = p_user_id and status = 'active'
     and erasure_requested_at is null
  returning * into v_session;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  update public.cards set status = 'voided' where id = v_session.card_id;

  -- Any pending enrichment for a voided session is pointless work.
  update public.jobs
     set status = 'dead', last_error = 'session_voided'
   where session_id = p_session_id and status in ('queued','running');

  insert into public.session_events(session_id, type)
  values (p_session_id, 'voided');

  return v_session;
end $fn$;

create or replace function public.register_card(
  p_session_id    uuid,      -- generated on the device (§15.4)
  p_code          text,
  p_event_id      uuid,
  p_user_id       uuid,
  p_registered_by text,
  p_first_name    text default null
) returns public.sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_card    public.cards;
  v_seq     int;
  v_session public.sessions;
begin
  -- 1. Idempotency: this exact client-generated id already landed. Returning the
  --    existing row is what makes an offline outbox flush safe to repeat (§17.1).
  select * into v_session
    from public.sessions
   where id = p_session_id and user_id = p_user_id;
  if found then
    -- A session pending removal is not handed back: its details are not the rep's to read.
    if v_session.erasure_requested_at is not null then
      raise exception 'card_already_assigned' using errcode = 'P0001';
    end if;
    return v_session;
  end if;

  -- 2. Claim the card: its advisory lock first (removal, lead saving and purge take it too),
  --    then the row lock.
  --    The card is found by code alone: filtering by owner here could miss a card an ops
  --    reassignment is about to hand to this rep, and skip the lock.
  v_card.id := public.card_id_for_code(p_code);
  perform public.lock_card(v_card.id);
  perform public.lock_session(p_session_id);
  select * into v_card
    from public.cards
   where code = p_code and user_id = p_user_id
   for update;
  if not found then
    raise exception 'card_not_found' using errcode = 'P0002';
  end if;
  if v_card.status <> 'available' then
    raise exception 'card_already_assigned' using errcode = 'P0001';
  end if;

  -- 3. Take the next per-event sequence number under a row lock. RETURNING gives
  --    the new value, so subtracting one yields the number this card gets.
  update public.events
     set next_card_sequence = next_card_sequence + 1
   where id = p_event_id and user_id = p_user_id
  returning next_card_sequence - 1 into v_seq;
  if v_seq is null then
    raise exception 'event_not_found' using errcode = 'P0002';
  end if;

  update public.cards set status = 'assigned' where id = v_card.id;

  insert into public.sessions (id, user_id, card_id, event_id,
                               event_sequence_number, colour_tag,
                               prospect_name, registered_by)
  values (p_session_id, p_user_id, v_card.id, p_event_id,
          v_seq, public.colour_for_sequence(v_seq),
          p_first_name, p_registered_by)
  returning * into v_session;

  insert into public.session_events(session_id, type)
  values (v_session.id, 'registered');

  return v_session;
end $fn$;

-- 7. Final writes check the erasure flag under a session lock shared with removal.
create or replace function public.complete_enrichment(
  p_session_id uuid,
  p_research   jsonb,
  p_pitch      text,
  p_model      text,
  p_revision   int  default null,
  p_prompt     text default null
) returns text
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions where id = p_session_id for update;

  if not found then return 'missing'; end if;
  if v_session.status <> 'active' or v_session.erasure_requested_at is not null then
    return 'inactive';
  end if;
  if p_revision is not null and v_session.details_revision <> p_revision then return 'stale'; end if;
  if v_session.enrichment_status = 'completed' then return 'replay'; end if;

  update public.sessions
     set enrichment_status       = 'completed',
         research                = p_research,
         generated_pitch         = p_pitch,
         generated_pitch_model   = p_model,
         generated_pitch_prompt  = p_prompt,
         enrichment_completed_at = now(),
         enrichment_last_error   = null
   where id = p_session_id;

  insert into public.session_events(session_id, type, meta)
  values (p_session_id, 'enrichment_completed',
          jsonb_build_object('model', p_model, 'prompt', p_prompt));

  return 'committed';
end $fn$;

-- A turn for a session pending removal is dropped, not stored.
create or replace function public.record_chat_turn(
  p_session_id uuid,
  p_question   text,
  p_answer     text
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions
   where id = p_session_id and status = 'active' and erasure_requested_at is null for share;
  if not found then return; end if;

  insert into public.chat_messages(session_id, role, content)
  values (p_session_id, 'user', p_question);

  insert into public.chat_messages(session_id, role, content)
  values (p_session_id, 'assistant', p_answer);

  insert into public.session_events(session_id, type)
  values (p_session_id, 'chat_turn');
end $fn$;

create or replace function public.record_assistant_turn(
  p_session_id uuid,
  p_question text,
  p_answer text,
  p_source_topics text[] default '{}'
) returns void
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions
   where id = p_session_id and status = 'active' and erasure_requested_at is null for share;
  if not found then return; end if;

  insert into public.chat_messages(session_id, role, content)
  values (p_session_id, 'user', p_question);

  insert into public.chat_messages(session_id, role, content, source_topics)
  values (p_session_id, 'assistant', p_answer, p_source_topics);

  insert into public.session_events(session_id, type)
  values (p_session_id, 'chat_turn');
end $fn$;

create or replace function public.save_followup_draft(
  p_session_id uuid,
  p_channel    text,
  p_text       text
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_inserted int;
begin
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions
   where id = p_session_id and status = 'active' and erasure_requested_at is null for share;
  if not found then return false; end if;

  insert into public.followup_drafts(session_id, channel, draft_text)
  values (p_session_id, p_channel, p_text)
  on conflict (session_id) do nothing;

  get diagnostics v_inserted = row_count;
  if v_inserted = 1 then
    insert into public.session_events(session_id, type, meta)
    values (p_session_id, 'followup_drafted', jsonb_build_object('channel', p_channel));
  end if;
  return v_inserted = 1;
end $fn$;

-- The chat route's unanswered-question insert: the same locks and the same check.
create function public.record_chat_unanswered(p_session_id uuid, p_question text)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid;
begin
  perform public.lock_session_tree(p_session_id);
  select user_id into v_user from public.sessions
   where id = p_session_id and status = 'active' and erasure_requested_at is null for share;
  if not found then return false; end if;
  insert into public.chat_unanswered(session_id, user_id, question)
  values (p_session_id, v_user, p_question);
  return true;
end $fn$;
revoke all on function public.record_chat_unanswered(uuid, text) from public, anon, authenticated;
grant execute on function public.record_chat_unanswered(uuid, text) to service_role;

-- 8. The remaining writers take the rule's locks first (they are otherwise unchanged).

CREATE OR REPLACE FUNCTION public.approve_pitch(p_session_id uuid, p_user_id uuid, p_approved boolean, p_seen_revision integer DEFAULT NULL::integer, p_seen_status text DEFAULT NULL::text)
 RETURNS sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);
  update public.sessions s
     set pitch_approved_at       = case when p_approved then now() else null end,
         pitch_approved_revision = case when p_approved then s.details_revision else null end
   where s.id = p_session_id
     and s.user_id = p_user_id
     and s.status = 'active'
     and s.erasure_requested_at is null
     and (not p_approved or (s.enrichment_status in ('completed', 'failed')
                             and s.enrichment_status = p_seen_status
                             and s.details_revision = p_seen_revision))
  returning * into v_session;

  if not found then
    if p_approved and exists (
      select 1 from public.sessions s
       where s.id = p_session_id and s.user_id = p_user_id and s.status = 'active'
         and s.erasure_requested_at is null
    ) then
      raise exception 'pitch_changed' using errcode = 'P0001';
    end if;
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  insert into public.session_events(session_id, type)
  values (p_session_id, case when p_approved then 'pitch_approved' else 'pitch_unapproved' end);

  return v_session;
end $function$;

CREATE OR REPLACE FUNCTION public.confirm_prospect_website(p_session_id uuid, p_user_id uuid, p_website text)
 RETURNS sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);
  update public.sessions s
     set prospect_website      = nullif(p_website, ''),
         details_revision      = s.details_revision + 1,
         enrichment_status     = 'queued',
         enrichment_last_error = null
   where s.id = p_session_id
     and s.user_id = p_user_id
     and s.status = 'active'
     and s.erasure_requested_at is null
  returning * into v_session;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  insert into public.session_events(session_id, type, meta)
  values (p_session_id, 'website_confirmed', jsonb_build_object('website', p_website));

  insert into public.jobs(type, session_id, user_id, payload)
  values ('enrich', p_session_id, p_user_id,
          jsonb_build_object('details_revision', v_session.details_revision))
  on conflict (session_id, type) where status in ('queued', 'running') do update
     set payload = jobs.payload || excluded.payload,
         steps = '{}'::jsonb,
         run_after = now(),
         last_error = null
   where jobs.status = 'queued';

  return v_session;
end $function$;

CREATE OR REPLACE FUNCTION public.mark_prospect_request_done(p_session_id uuid, p_request_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions
  where id = p_session_id and user_id = p_user_id and status = 'active'
    and erasure_requested_at is null for update;
  if not found then return false; end if;
  update public.prospect_requests set status = 'done', done_at = now()
  where id = p_request_id and session_id = p_session_id and status = 'open';
  if found then
    update public.sessions set followup_sent_at = now() where id = p_session_id;
    return true;
  end if;
  return exists (select 1 from public.prospect_requests
                 where id = p_request_id and session_id = p_session_id and status = 'done');
end $function$;

CREATE OR REPLACE FUNCTION public.move_session_to_event(p_session_id uuid, p_event_id uuid, p_user_id uuid)
 RETURNS sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
  v_seq     int;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session
    from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active'
     and erasure_requested_at is null
   for update;
  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  if v_session.event_id = p_event_id then
    return v_session;
  end if;

  update public.events
     set next_card_sequence = next_card_sequence + 1
   where id = p_event_id and user_id = p_user_id
  returning next_card_sequence - 1 into v_seq;
  if v_seq is null then
    raise exception 'event_not_found' using errcode = 'P0002';
  end if;

  update public.sessions
     set event_id = p_event_id,
         event_sequence_number = v_seq,
         colour_tag = public.colour_for_sequence(v_seq)
   where id = p_session_id
  returning * into v_session;

  return v_session;
end $function$;

CREATE OR REPLACE FUNCTION public.record_prospect_view(p_session_id uuid, p_source text DEFAULT 'nfc'::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_was_first boolean;
  v_user_id   uuid;
  v_source    text := case when p_source = 'qr' then 'qr' else 'nfc' end;
begin
  perform public.lock_session_tree(p_session_id);
  -- SET expressions read the row as it was before this update, so the source is
  -- written exactly when first_viewed_at is. A view that lands after a removal, or after
  -- the session was released or voided, records nothing and queues no tap alert.
  update public.sessions
     set view_count        = view_count + 1,
         last_viewed_at    = now(),
         first_view_source = case when first_viewed_at is null then v_source
                                  else first_view_source end,
         first_viewed_at   = coalesce(first_viewed_at, now())
   where id = p_session_id
     and status = 'active'
     and erasure_requested_at is null
  returning (view_count = 1), user_id into v_was_first, v_user_id;

  if not found then
    return false;
  end if;

  if v_was_first then
    insert into public.session_events(session_id, type, meta)
    values (p_session_id, 'prospect_viewed', jsonb_build_object('source', v_source));

    insert into public.jobs(type, session_id, user_id)
    values ('notify_tap', p_session_id, v_user_id)
    on conflict do nothing;
  end if;

  return v_was_first;
end $function$;

CREATE OR REPLACE FUNCTION public.reject_enrichment(p_session_id uuid, p_research jsonb, p_reason text, p_revision integer DEFAULT NULL::integer)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions where id = p_session_id for update;

  if not found then return 'missing'; end if;
  if v_session.status <> 'active' or v_session.erasure_requested_at is not null then
    return 'inactive';
  end if;
  if p_revision is not null and v_session.details_revision <> p_revision then return 'stale'; end if;

  update public.sessions
     set enrichment_status     = 'failed',
         research              = p_research,
         generated_pitch       = null,
         generated_pitch_model = null,
         enrichment_last_error = left('quality_gate: ' || p_reason, 2000)
   where id = p_session_id;

  insert into public.session_events(session_id, type, meta)
  values (p_session_id, 'quality_gate_rejected', jsonb_build_object('reason', left(p_reason, 500)));

  return 'rejected';
end $function$;

CREATE OR REPLACE FUNCTION public.replace_prospect_request(p_session_id uuid, p_kind text, p_channel text, p_contact_value text, p_best_time text, p_consent_version text, p_requester_token_hash text, p_answer_token_hash text)
 RETURNS prospect_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
  v_request public.prospect_requests;
  v_answer_owner boolean;
begin
  perform public.lock_session_tree(p_session_id);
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
end $function$;

CREATE OR REPLACE FUNCTION public.requeue_enrichment(p_session_id uuid, p_user_id uuid, p_guidance text DEFAULT NULL::text)
 RETURNS sessions
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active'
     and erasure_requested_at is null
     for update;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  if v_session.details_completed_at is null then
    raise exception 'details_missing' using errcode = 'P0001';
  end if;

  update public.sessions
     set details_revision      = details_revision + 1,
         enrichment_status     = 'queued',
         enrichment_last_error = null,
         pitch_guidance        = nullif(left(btrim(coalesce(p_guidance, '')), 200), '')
   where id = p_session_id
  returning * into v_session;

  insert into public.session_events(session_id, type)
  values (p_session_id, 're_enrich_requested');

  insert into public.jobs(type, session_id, user_id, payload)
  values ('enrich', p_session_id, p_user_id,
          jsonb_build_object('details_revision', v_session.details_revision))
  on conflict (session_id, type) where status in ('queued', 'running') do update
     set payload = jobs.payload || excluded.payload,
         steps = '{}'::jsonb,
         run_after = now(),
         last_error = null
   where jobs.status = 'queued';

  return v_session;
end $function$;

CREATE OR REPLACE FUNCTION public.save_session_details(p_session_id uuid, p_user_id uuid, p_details jsonb, p_enqueue boolean DEFAULT true)
 RETURNS sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);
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
end $function$;

CREATE OR REPLACE FUNCTION public.set_rep_pitch(p_session_id uuid, p_user_id uuid, p_text text)
 RETURNS sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
  v_text    text := nullif(btrim(p_text), '');
begin
  perform public.lock_session_tree(p_session_id);
  update public.sessions s
     set rep_pitch           = v_text,
         rep_pitch_edited_at = case when v_text is null then null else now() end
   where s.id = p_session_id
     and s.user_id = p_user_id
     and s.status = 'active'
     and s.erasure_requested_at is null
  returning * into v_session;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  insert into public.session_events(session_id, type)
  values (p_session_id, case when v_text is null then 'pitch_reset' else 'pitch_edited' end);

  return v_session;
end $function$;

CREATE OR REPLACE FUNCTION public.issue_screen_card(p_user_id uuid, p_code text)
 RETURNS TABLE(code text, screen_issued_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  -- Every card this call can change (the requested code, if it exists, and the rep's open
  -- screen cards it voids), locked in id order before any row lock.
  perform public.lock_card(x.id) from (
    select c.id from public.cards c
     where c.code = p_code
        or (c.user_id = p_user_id and c.screen_issued_at is not null and c.status = 'available')
     order by c.id) x;
  perform pg_advisory_xact_lock(hashtextextended('screen_qr:' || p_user_id::text, 0));
  if (select count(*) from public.screen_card_codes c where c.user_id = p_user_id
      and c.issued_at >= clock_timestamp() - interval '1 hour') >= 30 then
    return;
  end if;

  -- A scan that won the row lock already changed the status to assigned.
  update public.cards as c set status = 'voided'
    where c.user_id = p_user_id and c.screen_issued_at is not null and c.status = 'available';

  return query insert into public.cards as c(user_id, code, screen_issued_at)
    values (p_user_id, p_code, clock_timestamp()) returning c.code, c.screen_issued_at;
end $function$;

CREATE OR REPLACE FUNCTION public.mark_card_lost(p_code text, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_status text;
begin
  perform public.lock_card(public.card_id_for_code(p_code));
  select status into v_status
    from public.cards
   where code = p_code and user_id = p_user_id
   for update;
  if not found then
    raise exception 'card_not_found' using errcode = 'P0002';
  end if;
  if v_status <> 'available' then
    raise exception 'card_in_use' using errcode = 'P0001';
  end if;
  update public.cards set status = 'voided' where code = p_code and user_id = p_user_id;
end $function$;

CREATE OR REPLACE FUNCTION public.ops_reassign_card(p_code text, p_new_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_card public.cards;
begin
  perform public.lock_card(public.card_id_for_code(p_code));
  select * into v_card from public.cards where code = p_code for update;
  if not found then
    raise exception 'card_not_found' using errcode = 'P0002';
  end if;
  if v_card.status <> 'available'
     or exists (select 1 from public.sessions where card_id = v_card.id)
     or exists (select 1 from public.card_leads where card_id = v_card.id) then
    raise exception 'card_in_use' using errcode = 'P0001';
  end if;
  if not exists (select 1 from auth.users where id = p_new_user_id) then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
  update public.cards set user_id = p_new_user_id, batch_id = null where id = v_card.id;
end $function$;

CREATE OR REPLACE FUNCTION public.tap_register_card(p_session_id uuid, p_code text, p_user_id uuid, p_registered_by text)
 RETURNS sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_event uuid;
begin
  perform public.lock_card(public.card_id_for_code(p_code));
  perform public.lock_session(p_session_id);
  -- An idempotent replay must not create an "Unsorted" event as a side effect.
  if exists (select 1 from public.sessions
              where id = p_session_id and user_id = p_user_id) then
    return public.register_card(p_session_id, p_code, null, p_user_id, p_registered_by, null);
  end if;

  v_event := public.pick_event(p_user_id);
  return public.register_card(p_session_id, p_code, v_event, p_user_id, p_registered_by, null);
end $function$;

CREATE OR REPLACE FUNCTION public.sessions_guard_screen_qr()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_issued_at timestamptz;
begin
  perform public.lock_card(new.card_id);
  select screen_issued_at into v_issued_at from public.cards where id = new.card_id for update;
  if v_issued_at is not null then
    if v_issued_at + interval '5 minutes' <= clock_timestamp() then
      raise exception 'screen_qr_expired' using errcode = 'P0001';
    end if;
    if current_user in ('anon', 'authenticated')
       or new.registered_by is distinct from 'prospect_tap' then
      raise exception 'screen_qr_not_scanned' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $function$;


create or replace function public.claim_chat_response(p_session_id uuid, p_cap int default 5)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count int;
begin
  perform public.lock_session_tree(p_session_id);
  update public.sessions
     set chat_response_count = chat_response_count + 1
   where id = p_session_id
     and status = 'active' and erasure_requested_at is null
     and chat_response_count < p_cap
  returning chat_response_count into v_count;
  return v_count;
end $fn$;

create or replace function public.release_chat_response(p_session_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.lock_session_tree(p_session_id);
  update public.sessions
     set chat_response_count = chat_response_count - 1
   where id = p_session_id
     and chat_response_count > 0;
end $fn$;

-- 9. A removal cancels the session's queued enrich jobs (prospect_remove_session) and a restore
-- queues a fresh one (restore_prospect_removal), so claim_jobs needs no special case. The trigger
-- below ignores a session pending removal: a job that dies for it must not mark it failed.
CREATE OR REPLACE FUNCTION public.jobs_sync_enrichment()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session public.sessions;
  v_revision int;
begin
  if new.type <> 'enrich' or new.session_id is null or new.status not in ('running', 'dead') then
    return new;
  end if;

  -- A budget cancellation is already reflected on the session.
  if new.status = 'dead' and new.last_error = 'daily_budget' then
    return new;
  end if;

  select * into v_session from public.sessions where id = new.session_id for no key update;
  if not found or v_session.status <> 'active' or v_session.erasure_requested_at is not null
     or v_session.enrichment_status not in ('queued', 'processing') then
    return new;
  end if;

  -- A snapshot read after a save may have newer inputs than the claim.
  -- Use the checkpoint only for jobs claimed before revision tagging existed.
  -- Legacy running jobs with neither marker leave the session 'queued' only
  -- if a save superseded them.
  v_revision := coalesce(
    (new.payload->>'details_revision')::int,
    (new.steps #>> '{snapshot,session,details_revision}')::int,
    case when old.status = 'running' and v_session.enrichment_status = 'queued'
         then v_session.details_revision - 1 else v_session.details_revision end
  );

  if new.status = 'running' then
    if v_revision = v_session.details_revision then
      update public.sessions
         set enrichment_status     = 'processing',
             enrichment_started_at = coalesce(enrichment_started_at, now()),
             enrichment_attempts   = new.attempts
       where id = new.session_id;
    end if;

  elsif v_revision = v_session.details_revision then
    update public.sessions
       set enrichment_status     = 'failed',
           enrichment_last_error = new.last_error
     where id = new.session_id;

    insert into public.session_events (session_id, type, meta)
    values (new.session_id, 'enrichment_failed',
            jsonb_build_object('job_id', new.id, 'attempts', new.attempts));

  else
    update public.sessions
       set enrichment_status = 'queued', enrichment_last_error = null
     where id = new.session_id;

    insert into public.jobs(type, session_id, user_id, payload)
    values ('enrich', new.session_id, v_session.user_id,
            jsonb_build_object('details_revision', v_session.details_revision))
    on conflict (session_id, type) where status in ('queued', 'running') do nothing;
  end if;

  return new;
end
$function$;

-- Defined in 20261209090000, before erasure_requested_at existed: now skips a session
-- pending removal. Grants are unchanged.
create or replace function public.enable_review_before_live(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
begin
  update public.sessions s
     set pitch_approved_at       = now(),
         pitch_approved_revision = s.details_revision
   where s.user_id = p_user_id
     and s.status = 'active' and s.erasure_requested_at is null
     and s.enrichment_status in ('completed', 'failed')
     and s.pitch_approved_revision is distinct from s.details_revision;
  get diagnostics v_count = row_count;

  update public.profiles set review_before_live = true where id = p_user_id;
  return v_count;
end $fn$;

-- 10. The job functions treat a session pending removal like the daily-budget case: the job goes
-- 'dead' with last_error 'removal_requested' (an intentional cancel, see lib/jobs/cancel-reasons.ts),
-- is never requeued, and raises no job_dead alert (fail_job and reap_jobs report 'cancelled').
-- restore_prospect_removal queues enrichment again. restart/yield/fail take the session's locks
-- first (the lock rule); reap_jobs only ever uses SKIP LOCKED row locks and never waits.
create or replace function public.restart_job(p_job_id uuid, p_worker text)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_budget_denied boolean;
  v_removed boolean;
begin
  perform public.lock_session_tree((select session_id from public.jobs where id = p_job_id));
  select s.* into v_session
    from public.sessions s join public.jobs j on j.session_id = s.id
   where j.id = p_job_id and j.locked_by = p_worker and j.status = 'running' and j.type = 'enrich'
   for no key update of s;

  v_budget_denied := coalesce(v_session.enrichment_last_error = 'daily_budget', false);
  v_removed := v_session.erasure_requested_at is not null;

  update public.jobs j
     set status    = case when v_budget_denied or v_removed then 'dead' else 'queued' end,
         payload   = case when v_session.id is not null and not v_budget_denied and not v_removed
                          then j.payload || jsonb_build_object('details_revision', v_session.details_revision)
                          else j.payload end,
         steps     = case when v_budget_denied or v_removed then j.steps else '{}'::jsonb end,
         -- A same-revision release keeps the attempts already spent on it.
         attempts  = case when j.type <> 'enrich' then greatest(j.attempts - 1, 0)
                          when not v_budget_denied and not v_removed
                           and coalesce((j.payload->>'details_revision')::int,
                                        (j.steps #>> '{snapshot,session,details_revision}')::int)
                               <> v_session.details_revision then 0
                          else j.attempts end,
         run_after = now(),
         locked_at = null,
         locked_by = null,
         last_error = case when v_removed then 'removal_requested'
                           when v_budget_denied then 'daily_budget'
                           else j.last_error end
   where id = p_job_id and locked_by = p_worker and status = 'running';

  return found;
end
$fn$;

create or replace function public.yield_job(p_job_id uuid, p_worker text, p_delay_seconds int default 0)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_budget_denied boolean;
  v_removed boolean;
begin
  perform public.lock_session_tree((select session_id from public.jobs where id = p_job_id));
  select s.enrichment_last_error = 'daily_budget', s.erasure_requested_at is not null
    into v_budget_denied, v_removed
    from public.sessions s join public.jobs j on j.session_id = s.id
   where j.id = p_job_id and j.locked_by = p_worker and j.status = 'running' and j.type = 'enrich'
   for no key update of s;

  update public.jobs
     set status    = case when v_budget_denied or v_removed then 'dead' else 'queued' end,
         attempts  = case when v_budget_denied or v_removed then attempts else greatest(attempts - 1, 0) end,
         run_after = now() + make_interval(secs => greatest(p_delay_seconds, 0)),
         locked_at = null,
         locked_by = null,
         last_error = case when v_removed then 'removal_requested'
                           when v_budget_denied then 'daily_budget'
                           else last_error end
   where id = p_job_id and locked_by = p_worker and status = 'running';

  return found;
end
$fn$;

create or replace function public.fail_job(
  p_job_id uuid, p_worker text, p_error text, p_retry_in_seconds int
) returns text
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_budget_denied boolean;
  v_removed boolean;
  v_status text;
begin
  perform public.lock_session_tree((select session_id from public.jobs where id = p_job_id));
  select s.enrichment_last_error = 'daily_budget', s.erasure_requested_at is not null
    into v_budget_denied, v_removed
    from public.sessions s join public.jobs j on j.session_id = s.id
   where j.id = p_job_id and j.locked_by = p_worker and j.status = 'running' and j.type = 'enrich'
   for no key update of s;

  update public.jobs
     set status     = case
                        when v_budget_denied or v_removed or p_retry_in_seconds is null
                             or attempts >= max_attempts
                          then 'dead'
                        else 'queued'
                      end,
         run_after  = now() + make_interval(secs => coalesce(p_retry_in_seconds, 0)),
         last_error = case when v_removed then 'removal_requested'
                           when v_budget_denied then 'daily_budget'
                           else left(p_error, 2000) end,
         locked_at  = null,
         locked_by  = null
   where id = p_job_id and locked_by = p_worker and status = 'running'
  returning case when v_removed then 'cancelled' else status end into v_status;

  return v_status;
end
$fn$;

create or replace function public.reap_jobs(p_stale_after_seconds int)
returns table (job_id uuid, job_type text, outcome text)
language sql
set search_path = public, pg_temp
as $fn$
  with candidates as materialized (
    select id, type, session_id from public.jobs
     where status = 'running'
       and locked_at < now() - make_interval(secs => p_stale_after_seconds)
     for update skip locked
  ), ready as materialized (
    select c.id, s.enrichment_last_error = 'daily_budget' as budget_denied,
           coalesce(s.erasure_requested_at is not null, false) as removed
      from candidates c
      left join lateral (
        select id, enrichment_last_error, erasure_requested_at from public.sessions
         where id = c.session_id and c.type = 'enrich'
         for no key update skip locked
      ) s on true
     where c.type <> 'enrich' or c.session_id is null or s.id is not null
  )
  update public.jobs j
     set status     = case when r.budget_denied or r.removed or j.attempts >= j.max_attempts
                           then 'dead' else 'queued' end,
         run_after  = now(),
         last_error = case when r.removed then 'removal_requested'
                           when r.budget_denied then 'daily_budget'
                           else concat_ws(' | ', j.last_error,
                               'reaped: worker lock expired after ' || p_stale_after_seconds || 's')
                      end,
         locked_at  = null,
         locked_by  = null
    from ready r
   where j.id = r.id
  returning j.id, j.type, case when r.removed then 'cancelled' else j.status end;
$fn$;
