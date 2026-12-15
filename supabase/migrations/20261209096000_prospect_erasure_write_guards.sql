set local lock_timeout = '5s';

-- While a prospect's removal is pending (sessions.erasure_requested_at is set) nothing may
-- write to their session or act on it: no view or tap alert, no rep edit, approval, rating,
-- follow-up mark, request completion, event move or paid re-run, and no release or void that
-- would hand the card on while it is still marked removed. Every check is in the same statement as the write, so a removal that commits
-- first always wins. Restore clears erasure_requested_at and lifts all of them.
--
-- Old code never sets erasure_requested_at, so v0.2.2 behaves exactly as before.
-- Rollback: restore the previous definitions from
--   release_card              20260925093000_release_card.sql
--   void_session              20260921000600_functions.sql
--   record_prospect_view      20261113000000_prospect_answers.sql
--   set_rep_pitch             20260922090000_rep_pitch_review.sql
--   approve_pitch             20261021100000_review_before_live.sql
--   confirm_prospect_website  20261208170000_enrichment_revision_lifecycle.sql
--   requeue_enrichment        20261208170000_enrichment_revision_lifecycle.sql
--   rate_pitch                20260922090000_rep_pitch_review.sql
--   mark_followup_sent        20261106090000_followup_state.sql
--   mark_prospect_request_done 20261114110000_prospect_requests.sql
--   move_session_to_event     20260929091000_move_session_event.sql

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

-- Count and timestamp each prospect view in the same row update.
create or replace function public.record_prospect_view(p_session_id uuid, p_source text default 'nfc')
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_was_first boolean;
  v_user_id   uuid;
  v_source    text := case when p_source = 'qr' then 'qr' else 'nfc' end;
begin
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
end $fn$;

create or replace function public.set_rep_pitch(
  p_session_id uuid,
  p_user_id    uuid,
  p_text       text
) returns public.sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_text    text := nullif(btrim(p_text), '');
begin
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
end $fn$;

create or replace function public.approve_pitch(
  p_session_id     uuid,
  p_user_id        uuid,
  p_approved       boolean,
  p_seen_revision  integer default null,
  p_seen_status    text    default null
) returns public.sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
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
end $fn$;

create or replace function public.confirm_prospect_website(
  p_session_id uuid,
  p_user_id    uuid,
  p_website    text
) returns public.sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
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
end $fn$;

create or replace function public.requeue_enrichment(
  p_session_id uuid,
  p_user_id    uuid,
  p_guidance   text default null
) returns public.sessions
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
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
end $fn$;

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
  select * into v_session
    from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active'
     and erasure_requested_at is null;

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
   where session_id = p_session_id
     and exists (
       select 1 from public.sessions s
        where s.id = p_session_id and s.user_id = p_user_id and s.status = 'active' and s.erasure_requested_at is null
     );

  return exists (
    select 1 from public.sessions
     where id = p_session_id and user_id = p_user_id and status = 'active' and erasure_requested_at is null
  );
end $fn$;

create or replace function public.mark_prospect_request_done(
  p_session_id uuid, p_request_id uuid, p_user_id uuid
) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $fn$
begin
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
end $fn$;

create or replace function public.move_session_to_event(
  p_session_id uuid,
  p_event_id   uuid,
  p_user_id    uuid
) returns public.sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_seq     int;
begin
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
end $fn$;
