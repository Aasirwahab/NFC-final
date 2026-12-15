-- Rolls back only once every card-free lead has been connected or removed by its owner.
-- BEGIN ROLLBACK
-- begin;
-- alter table public.sessions alter column card_id set not null;
-- drop function public.create_rep_lead(uuid, uuid);
-- drop function public.create_card_free_lead(uuid);
-- drop function public.connect_lead_card(uuid, uuid, text);
-- create or replace function public.lock_session_tree(p_session_id uuid) returns void
-- language plpgsql set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_card uuid;
-- begin
--   select card_id into v_card from public.sessions where id = p_session_id;
--   if found then
--     perform public.lock_card(v_card);
--     perform public.lock_session(p_session_id);
--   end if;
-- end $fn$;
-- create or replace function public.delete_session(p_session_id uuid, p_user_id uuid)
-- returns boolean
-- language plpgsql security definer set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_session public.sessions;
--   v_visitor_hash text;
--   v_uids text[];
--   v_chain text[];
-- begin
--   -- The card's advisory lock before any row lock: the one point every path shares.
--   select card_id into v_session.card_id from public.sessions
--    where id = p_session_id and user_id = p_user_id;
--   if not found then return false; end if;
--   perform public.lock_card(v_session.card_id);
--   perform public.lock_session(p_session_id);
--   perform public.lock_bookings();
--   select * into v_session from public.sessions
--    where id = p_session_id and user_id = p_user_id for update;
--   if not found then return false; end if;
--
--   -- Serialize with portfolio shares before removing any leads.
--   perform 1 from public.cards where id = v_session.card_id for update;
--   -- Only a live session still holds its card. A voided session's card is already voided, and
--   -- a released one went back to stock and may now carry someone else's session: never void it.
--   if v_session.status = 'active' then
--     update public.cards set status = 'voided' where id = v_session.card_id;
--   end if;
--   select visitor_token_hash into v_visitor_hash
--     from public.prospect_removals where session_id = p_session_id;
--   -- Leads left while this session was live go with it (also cascaded by the foreign key);
--   -- older ones are matched by the visitor's token hash.
--   delete from public.card_leads where session_id = p_session_id;
--   delete from public.card_leads
--    where card_id = v_session.card_id
--      and visitor_token_hash in (
--        v_session.prospect_visit_token_hash, v_session.prospect_answer_token_hash, v_visitor_hash
--      );
--   -- Leads saved before v0.3.0 carry neither link. On this card, one left since this session
--   -- was registered under an email the prospect gave (the rep's record or their own answers)
--   -- is theirs; card_leads.email is stored lower-case. prospect_remove_session links these
--   -- first, so they are hidden during the grace period too.
--   delete from public.card_leads
--    where card_id = v_session.card_id
--      and session_id is null and visitor_token_hash is null
--      and created_at >= v_session.registered_at
--      and email in (lower(btrim(v_session.prospect_email)),
--                    lower(btrim(v_session.prospect_submitted_email)));
--
--   -- Session locks serialize this with deliveries that know the session, directly or
--   -- through a booking. Save the hashes before deleting their source rows.
--   insert into public.erased_booking_uids(uid_hash)
--   select encode(sha256(convert_to(provider_event_id, 'UTF8')), 'hex')
--     from public.bookings where session_id = p_session_id and provider = 'cal.com'
--   on conflict do nothing;
--   -- Replacements of these bookings that arrived before their session was known are still
--   -- unlinked: scrub them and tombstone their UIDs too, along the whole chain.
--   select coalesce(array_agg(provider_event_id), '{}') into v_uids
--     from public.bookings where session_id = p_session_id and provider = 'cal.com';
--   if cardinality(v_uids) > 0 then
--     select coalesce(array_agg(uid), '{}') into v_chain from (
--       with recursive chain(uid) as (
--         select b.provider_event_id from public.bookings b
--          where b.provider = 'cal.com' and b.rescheduled_from_uid = any(v_uids)
--         union
--         select b.provider_event_id from public.bookings b join chain c
--           on b.rescheduled_from_uid = c.uid and b.provider = 'cal.com'
--       ) select uid from chain
--     ) c;
--     insert into public.erased_booking_uids(uid_hash)
--     select encode(sha256(convert_to(u, 'UTF8')), 'hex') from unnest(v_chain) u
--     on conflict do nothing;
--     update public.bookings set prospect_email = null, prospect_name = null, session_id = null
--      where provider = 'cal.com' and provider_event_id = any(v_chain) and session_id is distinct from p_session_id;
--   end if;
--   delete from public.bookings where session_id = p_session_id;
--
--   update public.prospect_removals
--      set status = 'erased', session_id = null, visitor_token_hash = null
--    where session_id = p_session_id;
--   -- Chat, events, drafts, ratings, requests and jobs cascade.
--   delete from public.sessions where id = p_session_id;
--   return true;
-- end $fn$;
-- create or replace function public.prospect_remove_session(
--   p_session_id uuid, p_user_id uuid, p_proof text, p_visitor_token_hash text default null
-- ) returns boolean
-- language plpgsql security definer set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_session public.sessions;
-- begin
--   select card_id into v_session.card_id from public.sessions
--    where id = p_session_id and user_id = p_user_id and status = 'active';
--   if not found then return false; end if;
--   perform public.lock_card(v_session.card_id);
--   perform public.lock_session(p_session_id);
--   -- The immediate proofs go on to delete_session, which takes the bookings lock: take it now,
--   -- before the session row lock below, as the rule requires.
--   if p_proof <> 'first_visit' then perform public.lock_bookings(); end if;
--   -- Only the card's live session: a voided or released one no longer owns the card, which may
--   -- already carry another prospect's session.
--   select * into v_session from public.sessions
--    where id = p_session_id and user_id = p_user_id and status = 'active' for update;
--   if not found then return false; end if;
--
--   if p_proof = 'first_visit' and v_session.erasure_requested_at is not null then
--     return true; -- A retry neither creates another notice nor restarts the clock.
--   end if;
--
--   update public.cards set prospect_details_removed = true where id = v_session.card_id;
--   -- The visitor's own leads follow the session from now on, even after a restore clears the hash.
--   if p_visitor_token_hash is not null then
--     update public.card_leads set session_id = p_session_id
--      where card_id = v_session.card_id and visitor_token_hash = p_visitor_token_hash
--        and session_id is null;
--   end if;
--   -- The same rule delete_session uses for leads from before v0.3.0, which carry no link.
--   update public.card_leads set session_id = p_session_id
--    where card_id = v_session.card_id
--      and session_id is null and visitor_token_hash is null
--      and created_at >= v_session.registered_at
--      and email in (lower(btrim(v_session.prospect_email)),
--                    lower(btrim(v_session.prospect_submitted_email)));
--   if v_session.erasure_requested_at is null then
--     insert into public.prospect_removals(user_id, event_id, proof, status, session_id, visitor_token_hash)
--     values (p_user_id, v_session.event_id, p_proof, 'pending', p_session_id, p_visitor_token_hash);
--   end if;
--
--   if p_proof = 'first_visit' then
--     update public.sessions set erasure_requested_at = now() where id = p_session_id;
--     -- A queued enrichment would only pay for, then fail on, a session nobody may read; cancel it
--     -- (the trigger ignores a session pending removal). A running one finishes or fails on its own.
--     -- Restore queues a new one. 'dead' is what void_session uses; queue_stats ignores it.
--     update public.jobs set status = 'dead', last_error = 'removal_requested'
--      where session_id = p_session_id and type = 'enrich' and status = 'queued';
--     return true;
--   end if;
--
--   return public.delete_session(p_session_id, p_user_id);
-- end $fn$;
-- create or replace function public.release_card(
--   p_session_id uuid,
--   p_user_id    uuid
-- ) returns public.sessions
-- language plpgsql
-- security definer
-- set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_session public.sessions;
-- begin
--   select card_id into v_session.card_id from public.sessions
--    where id = p_session_id and user_id = p_user_id;
--   if found then
--     perform public.lock_card(v_session.card_id);
--     perform public.lock_session(p_session_id);
--   end if;
--
--   update public.sessions
--      set status = 'voided'
--    where id = p_session_id
--      and user_id = p_user_id
--      and status = 'active'
--      and erasure_requested_at is null
--      and details_completed_at is null
--      and first_viewed_at is null
--      and view_count = 0
--   returning * into v_session;
--
--   if not found then
--     raise exception 'card_not_releasable' using errcode = 'P0002';
--   end if;
--
--   -- A card goes back to stock clean: the next session must never inherit a removal.
--   update public.cards set status = 'available', prospect_details_removed = false
--    where id = v_session.card_id;
--
--   update public.jobs
--      set status = 'dead', last_error = 'card_released'
--    where session_id = p_session_id and status in ('queued','running');
--
--   insert into public.session_events(session_id, type)
--   values (p_session_id, 'released');
--
--   return v_session;
-- end $fn$;
-- create or replace function public.void_session(
--   p_session_id uuid,
--   p_user_id    uuid
-- ) returns public.sessions
-- language plpgsql
-- security definer
-- set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_session public.sessions;
-- begin
--   select card_id into v_session.card_id from public.sessions
--    where id = p_session_id and user_id = p_user_id;
--   if found then
--     perform public.lock_card(v_session.card_id);
--     perform public.lock_session(p_session_id);
--   end if;
--
--   update public.sessions
--      set status = 'voided'
--    where id = p_session_id and user_id = p_user_id and status = 'active'
--      and erasure_requested_at is null
--   returning * into v_session;
--
--   if not found then
--     raise exception 'session_not_found' using errcode = 'P0002';
--   end if;
--
--   update public.cards set status = 'voided' where id = v_session.card_id;
--
--   -- Any pending enrichment for a voided session is pointless work.
--   update public.jobs
--      set status = 'dead', last_error = 'session_voided'
--    where session_id = p_session_id and status in ('queued','running');
--
--   insert into public.session_events(session_id, type)
--   values (p_session_id, 'voided');
--
--   return v_session;
-- end $fn$;
-- CREATE OR REPLACE FUNCTION public.approve_pitch(p_session_id uuid, p_user_id uuid, p_approved boolean, p_seen_revision integer DEFAULT NULL::integer, p_seen_status text DEFAULT NULL::text)
--  RETURNS sessions
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public', 'pg_temp'
-- AS $function$
-- declare
--   v_session public.sessions;
-- begin
--   perform public.lock_session_tree(p_session_id);
--   update public.sessions s
--      set pitch_approved_at       = case when p_approved then now() else null end,
--          pitch_approved_revision = case when p_approved then s.details_revision else null end
--    where s.id = p_session_id
--      and s.user_id = p_user_id
--      and s.status = 'active'
--      and s.erasure_requested_at is null
--      and (not p_approved or (s.enrichment_status in ('completed', 'failed')
--                              and s.enrichment_status = p_seen_status
--                              and s.details_revision = p_seen_revision))
--   returning * into v_session;
--
--   if not found then
--     if p_approved and exists (
--       select 1 from public.sessions s
--        where s.id = p_session_id and s.user_id = p_user_id and s.status = 'active'
--          and s.erasure_requested_at is null
--     ) then
--       raise exception 'pitch_changed' using errcode = 'P0001';
--     end if;
--     raise exception 'session_not_found' using errcode = 'P0002';
--   end if;
--
--   insert into public.session_events(session_id, type)
--   values (p_session_id, case when p_approved then 'pitch_approved' else 'pitch_unapproved' end);
--
--   return v_session;
-- end $function$;
-- create or replace function public.purge_expired_sessions(
--   p_months int, p_now timestamptz default now(), p_limit int default 500
-- )
-- returns int
-- language plpgsql security definer
-- set search_path = public, pg_temp
-- set lock_timeout = '10s'
-- as $fn$
-- declare
--   v_cand record;
--   v_session record;
--   v_count int := 0;
--   v_n int;
-- begin
--   if p_months is null or p_months < 1 then
--     raise exception 'retention must be at least one month';
--   end if;
--   if p_limit is null or p_limit < 1 or p_limit > 500 then
--     raise exception 'batch must be 1 to 500';
--   end if;
--
--   -- A second purge (a cron run whose lease lapsed) does nothing and returns null; the cron
--   -- then stops without publishing anything and tries again later.
--   if not pg_try_advisory_xact_lock(hashtextextended('purge_expired_sessions', 0)) then
--     return null; -- busy: distinct from "nothing was due" (0), so the cron cannot call the day done
--   end if;
--   -- The bookings lock, taken while this transaction holds nothing else. After it, purge only
--   -- TRIES the card and session locks, so it never waits on an advisory lock while it holds rows.
--   perform public.lock_bookings();
--
--   -- An approved pilot request is an active access grant.
--   delete from public.early_access_requests
--    where approved_at is null
--      and greatest(created_at, updated_at) < p_now - make_interval(months => 12);
--
--   delete from public.bookings
--    where session_id is null
--      and coalesce(starts_at, created_at) < p_now - make_interval(months => 12);
--
--   -- Backstop for racing Cal.com deliveries, SCRUB ONLY: purge never updates bookings.session_id
--   -- (that foreign-key update needs a key-share lock on a session row, which purge must not
--   -- wait for). Linking stays in record_booking. A replacement recorded unlinked while its
--   -- predecessor's session was being erased has its attendee data scrubbed, and its UID
--   -- tombstoned, down the chain. Stated guarantee: gone by the next purge run, within a day.
--   loop
--     with hit as (
--       select r.id from public.bookings r
--        where r.provider = 'cal.com' and r.session_id is null
--          and r.rescheduled_from_uid is not null
--          and encode(sha256(convert_to(r.rescheduled_from_uid, 'UTF8')), 'hex') in (
--                select uid_hash from public.erased_booking_uids)
--          and (r.prospect_email is not null or r.prospect_name is not null
--               or encode(sha256(convert_to(r.provider_event_id, 'UTF8')), 'hex') not in (
--                    select uid_hash from public.erased_booking_uids))
--     ), scrubbed as (
--       update public.bookings b set prospect_email = null, prospect_name = null
--         from hit where b.id = hit.id
--       returning b.provider_event_id
--     ), tomb as (
--       insert into public.erased_booking_uids(uid_hash)
--       select encode(sha256(convert_to(provider_event_id, 'UTF8')), 'hex') from scrubbed
--       on conflict do nothing
--       returning 1
--     )
--     select count(*) into v_n from scrubbed;
--     exit when v_n = 0;
--   end loop;
--
--   -- Legacy rows: unlinked bookings that existed when this migration ran carry no link to a
--   -- predecessor (the old RPC never stored one), so the chain backstop cannot reach them. Their
--   -- attendee data is scrubbed once the meeting itself is over by 7 days (the meeting's start,
--   -- or, with no start time, creation, and only for a cancelled or rescheduled one). An upcoming
--   -- or recent meeting always keeps its attendee; rows recorded after the migration are never
--   -- touched by this rule. Guarantee for legacy replacements: seven days after their meeting.
--   update public.bookings set prospect_email = null, prospect_name = null
--    where legacy_unlinked and session_id is null
--      and (prospect_email is not null or prospect_name is not null)
--      and ((starts_at is not null and starts_at < p_now - interval '7 days')
--           or (starts_at is null and status in ('cancelled', 'rescheduled')
--               and created_at < p_now - interval '7 days'));
--
--   -- Candidates are read without locks. Each is then locked in the rule's order by TRYING the
--   -- card and session locks (a busy one is skipped, retried next run), then its row, and only
--   -- then rechecked, in a separate statement with a fresh snapshot, so a booking or an
--   -- activity that landed since the candidate list was read keeps the session.
--   for v_cand in
--     select s.id, s.card_id from public.sessions s
--      where s.erasure_requested_at <= p_now - interval '168 hours'
--         or (
--           s.erasure_requested_at is null
--           and greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
--               < p_now - make_interval(months => p_months)
--           and not exists (
--             select 1 from public.bookings b
--              where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
--           )
--         )
--      order by s.erasure_requested_at asc nulls last, s.id
--      limit p_limit
--   loop
--     continue when not public.try_lock_card(v_cand.card_id);
--     continue when not public.try_lock_session(v_cand.id);
--     perform 1 from public.sessions where id = v_cand.id for update skip locked;
--     continue when not found;
--     select s.id, s.user_id into v_session from public.sessions s
--      where s.id = v_cand.id
--        and (s.erasure_requested_at <= p_now - interval '168 hours'
--          or (s.erasure_requested_at is null
--              and greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
--                  < p_now - make_interval(months => p_months)
--              and not exists (
--                select 1 from public.bookings b
--                 where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
--              )));
--     if found and public.delete_session(v_session.id, v_session.user_id) then
--       v_count := v_count + 1;
--     end if;
--   end loop;
--
--   -- The lead foreign key also removes queued and completed notification jobs.
--   delete from public.card_leads
--    where greatest(created_at, consent_at) < p_now - make_interval(months => p_months);
--
--   return v_count;
-- end $fn$;
-- create or replace function public.queue_no_tap_followups(p_now timestamptz default now())
-- returns int
-- language plpgsql
-- security definer
-- set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_count int;
-- begin
--   insert into public.jobs(type, session_id, user_id)
--   select 'followup', s.id, s.user_id
--     from public.sessions s
--    where s.status = 'active'
--      and s.first_viewed_at is null
--      and s.details_completed_at is not null
--      and s.registered_at <  p_now - interval '24 hours'
--      -- Not for sessions from long before this feature existed.
--      and s.registered_at >= p_now - interval '30 days'
--      and s.erasure_requested_at is null
--      and not exists (select 1 from public.followup_drafts d where d.session_id = s.id)
--   on conflict do nothing;
--
--   get diagnostics v_count = row_count;
--   return v_count;
-- end $fn$;
-- create or replace function public.enable_review_before_live(p_user_id uuid)
-- returns integer
-- language plpgsql
-- security definer
-- set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_count integer;
-- begin
--   update public.sessions s
--      set pitch_approved_at       = now(),
--          pitch_approved_revision = s.details_revision
--    where s.user_id = p_user_id
--      and s.status = 'active' and s.erasure_requested_at is null
--      and s.enrichment_status in ('completed', 'failed')
--      and s.pitch_approved_revision is distinct from s.details_revision;
--   get diagnostics v_count = row_count;
--
--   update public.profiles set review_before_live = true where id = p_user_id;
--   return v_count;
-- end $fn$;
-- CREATE OR REPLACE FUNCTION public.save_session_details(p_session_id uuid, p_user_id uuid, p_details jsonb, p_enqueue boolean DEFAULT true)
--  RETURNS sessions
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public', 'pg_temp'
-- AS $function$
-- declare
--   v_session public.sessions;
-- begin
--   perform public.lock_session_tree(p_session_id);
--   update public.sessions s
--      set prospect_name    = nullif(p_details->>'prospect_name', ''),
--          prospect_company = nullif(p_details->>'prospect_company', ''),
--          prospect_email   = nullif(p_details->>'prospect_email', ''),
--          prospect_phone   = nullif(p_details->>'prospect_phone', ''),
--          linkedin_url     = nullif(p_details->>'linkedin_url', ''),
--          niche            = nullif(p_details->>'niche', ''),
--          problems         = case
--                               when jsonb_array_length(coalesce(p_details->'problems', '[]'::jsonb)) > 0
--                                 then array(select jsonb_array_elements_text(p_details->'problems'))
--                               when s.details_completed_at is null
--                                 then coalesce(s.prospect_picked_problems, '{}')
--                               else '{}'::text[]
--                             end,
--          custom_problems  = nullif(p_details->>'custom_problems', ''),
--          memorable_info   = nullif(p_details->>'memorable_info', ''),
--          prospect_website = nullif(p_details->>'prospect_website', ''),
--          details_revision      = s.details_revision + 1,
--          details_completed_at  = now(),
--          -- Over budget: a pitch that already exists stays only while the name and company it
--          -- was written for are unchanged; otherwise it would describe the wrong person, so
--          -- the template shows.
--          enrichment_status     = case when p_enqueue then 'queued'
--                                       when s.enrichment_status = 'completed'
--                                        and s.prospect_name    is not distinct from nullif(p_details->>'prospect_name', '')
--                                        and s.prospect_company is not distinct from nullif(p_details->>'prospect_company', '')
--                                         then 'completed'
--                                       else 'failed' end,
--          enrichment_last_error = case when p_enqueue then null
--                                       when s.enrichment_status = 'completed'
--                                        and s.prospect_name    is not distinct from nullif(p_details->>'prospect_name', '')
--                                        and s.prospect_company is not distinct from nullif(p_details->>'prospect_company', '')
--                                         then s.enrichment_last_error
--                                       else 'daily_budget' end
--    where s.id = p_session_id
--      and s.user_id = p_user_id
--      and s.status = 'active'
--      and s.erasure_requested_at is null
--   returning * into v_session;
--
--   if not found then
--     raise exception 'session_not_found' using errcode = 'P0002';
--   end if;
--
--   insert into public.session_events(session_id, type)
--   values (p_session_id, 'details_saved');
--
--   if p_enqueue then
--     insert into public.jobs(type, session_id, user_id, payload)
--     values ('enrich', p_session_id, p_user_id,
--             jsonb_build_object('details_revision', v_session.details_revision))
--     on conflict (session_id, type) where status in ('queued', 'running') do update
--        set payload = jobs.payload || excluded.payload,
--            steps = '{}'::jsonb,
--            run_after = now(),
--            last_error = null
--      where jobs.status = 'queued';
--   else
--     update public.jobs
--        set status = 'dead', last_error = 'daily_budget'
--      where session_id = p_session_id and type = 'enrich' and status = 'queued';
--   end if;
--
--   return v_session;
-- end $function$;
-- create or replace function public.pick_event(p_user_id uuid)
-- returns uuid
-- language plpgsql
-- security definer
-- set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_tz    text;
--   v_today date;
--   v_id    uuid;
-- begin
--   select timezone into v_tz from public.profiles where id = p_user_id;
--   begin
--     v_today := (now() at time zone coalesce(v_tz, 'UTC'))::date;
--   exception when others then
--     -- An unrecognised zone name must never stop a first tap.
--     v_today := (now() at time zone 'UTC')::date;
--   end;
--
--   select id into v_id
--     from public.events
--    where user_id = p_user_id
--      and name <> 'Unsorted'
--      and event_date between v_today - 2 and v_today + 1
--    order by abs(event_date - v_today), event_date desc, created_at desc
--    limit 1;
--   if v_id is not null then
--     return v_id;
--   end if;
--
--   insert into public.events (user_id, name, niches)
--   values (
--     p_user_id,
--     'Unsorted',
--     coalesce(
--       (select niches from public.events
--         where user_id = p_user_id order by created_at desc limit 1),
--       '[]'::jsonb)
--   )
--   on conflict (user_id) where name = 'Unsorted' do nothing
--   returning id into v_id;
--   if v_id is not null then
--     return v_id;
--   end if;
--
--   select id into v_id
--     from public.events
--    where user_id = p_user_id and name = 'Unsorted';
--   return v_id;
-- end $fn$;
-- drop function public.pick_event(uuid, boolean);
-- commit;
-- END ROLLBACK

alter table public.sessions alter column card_id drop not null;

create or replace function public.lock_session_tree(p_session_id uuid) returns void
language plpgsql set search_path = public, pg_temp
as $fn$
declare
  v_card uuid;
begin
  select card_id into v_card from public.sessions where id = p_session_id;
  if found then
    perform public.lock_card(v_card);
    perform public.lock_session(p_session_id);
    -- If a bind won between the reads, retry in card-then-session order.
    if exists (select 1 from public.sessions
                where id = p_session_id and card_id is distinct from v_card) then
      raise exception 'session_card_changed' using errcode = '40001';
    end if;
  end if;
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
  perform public.lock_session_tree(p_session_id);
  -- The immediate proofs go on to delete_session, which takes the bookings lock: take it now,
  -- before the session row lock below, as the rule requires.
  if p_proof <> 'first_visit' then perform public.lock_bookings(); end if;
  -- Only the card's live session: a voided or released one no longer owns the card, which may
  -- already carry another prospect's session.
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active' and card_id is not null for update;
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
  perform public.lock_session_tree(p_session_id);

  update public.sessions
     set status = 'voided'
   where id = p_session_id
     and user_id = p_user_id
     and status = 'active'
     and card_id is not null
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
  perform public.lock_session_tree(p_session_id);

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
  if p_approved and exists (
    select 1 from public.sessions
     where id = p_session_id and user_id = p_user_id and status = 'active'
       and erasure_requested_at is null and card_id is null
  ) then
    raise exception 'card_required' using errcode = 'P0001';
  end if;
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
     and s.card_id is not null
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
     and s.card_id is not null
     and s.enrichment_status in ('completed', 'failed')
     and s.pitch_approved_revision is distinct from s.details_revision;
  get diagnostics v_count = row_count;

  update public.profiles set review_before_live = true where id = p_user_id;
  return v_count;
end $fn$;

CREATE OR REPLACE FUNCTION public.save_session_details(p_session_id uuid, p_user_id uuid, p_details jsonb, p_enqueue boolean DEFAULT true)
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
  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  v_problems := case
    when jsonb_array_length(coalesce(p_details->'problems', '[]'::jsonb)) > 0
      then array(select jsonb_array_elements_text(p_details->'problems'))
    when v_session.details_completed_at is null
      then coalesce(v_session.prospect_picked_problems, '{}')
    else '{}'::text[]
  end;
  v_conversational := cardinality(v_problems) > 0 or v_custom_problems is not null;
  if not v_conversational and v_session.card_id is not null then
    raise exception 'details_missing' using errcode = 'P0001';
  end if;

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

-- Share the current-event window and tie-breaks. Card-free leads can also
-- use the nearest dated event outside that window, as on the Board.
create function public.pick_event(p_user_id uuid, p_allow_nearest boolean)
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
    v_today := (now() at time zone coalesce(v_tz, 'UTC'))::date;
  exception when others then
    -- An unrecognised zone name must never stop a first tap.
    v_today := (now() at time zone 'UTC')::date;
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
revoke execute on function public.pick_event(uuid, boolean) from public, anon, authenticated, service_role;

create or replace function public.pick_event(p_user_id uuid)
returns uuid
language sql
security definer
set search_path = public, pg_temp
as $fn$
  select public.pick_event(p_user_id, false);
$fn$;

-- A client-generated id makes retries safe. Numbering is shared with first tap.
create function public.create_card_free_lead(p_session_id uuid)
returns uuid
language plpgsql set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := auth.uid();
  v_event uuid;
  v_seq int;
begin
  if v_user is null then raise exception 'not_signed_in' using errcode = '42501'; end if;
  perform public.lock_session(p_session_id);
  if exists (select 1 from public.sessions
             where id = p_session_id and user_id = v_user and status = 'active'
               and erasure_requested_at is null) then
    return p_session_id;
  end if;

  v_event := public.pick_event(v_user, true);
  update public.events
     set next_card_sequence = next_card_sequence + 1
   where id = v_event and user_id = v_user
  returning next_card_sequence - 1 into v_seq;

  insert into public.sessions (id, user_id, event_id, event_sequence_number, colour_tag, registered_by)
  values (p_session_id, v_user, v_event, v_seq, public.colour_for_sequence(v_seq), 'manual');
  insert into public.session_events(session_id, type) values (p_session_id, 'registered');
  return p_session_id;
end $fn$;

revoke execute on function public.create_card_free_lead(uuid) from public, anon, authenticated, service_role;
-- The server verifies the user's identity AND invitation before calling this
-- service-only entry point. A public JWT alone cannot create a rep lead.
create function public.create_rep_lead(p_session_id uuid, p_rep_id uuid)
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
  v_id := public.create_card_free_lead(p_session_id);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  return v_id;
end $fn$;

revoke execute on function public.create_rep_lead(uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_rep_lead(uuid, uuid) to service_role;

create function public.connect_lead_card(p_session_id uuid, p_user_id uuid, p_code text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_card public.cards;
  v_session public.sessions;
begin
  perform public.lock_card(public.card_id_for_code(p_code));
  perform public.lock_session(p_session_id);

  select * into v_card from public.cards
   where code = p_code and user_id = p_user_id for update;
  if not found then raise exception 'card_not_found' using errcode = 'P0002'; end if;

  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active'
     and erasure_requested_at is null for update;
  if not found then raise exception 'session_not_found' using errcode = 'P0002'; end if;

  if v_card.screen_issued_at is not null then
    raise exception 'physical_card_required' using errcode = 'P0001';
  end if;
  if v_session.card_id = v_card.id and v_card.status = 'assigned' then return p_session_id; end if;
  if v_session.card_id is not null then
    raise exception 'lead_has_card' using errcode = 'P0001';
  end if;
  if v_card.status = 'voided' then raise exception 'card_voided' using errcode = 'P0001'; end if;
  if v_card.status <> 'available' or v_card.prospect_details_removed
    or exists (select 1 from public.sessions where card_id = v_card.id and status = 'active') then
    raise exception 'card_already_assigned' using errcode = 'P0001';
  end if;

  update public.cards set status = 'assigned' where id = v_card.id;
  update public.sessions set card_id = v_card.id where id = p_session_id;
  insert into public.session_events(session_id, type) values (p_session_id, 'card_connected');
  return p_session_id;
end $fn$;

revoke execute on function public.connect_lead_card(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.connect_lead_card(uuid, uuid, text) to service_role;
