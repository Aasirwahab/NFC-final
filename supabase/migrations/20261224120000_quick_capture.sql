-- BEGIN ROLLBACK
-- drop function public.add_prospect_answers(uuid, uuid, text, boolean, jsonb, text);
-- drop function public.save_prospect_contact(uuid, uuid, text, text, text, boolean, text, text, jsonb, text, text, integer);
-- drop function public.merge_prospect_answers(jsonb, jsonb);
-- drop function public.prospect_contact_claim(uuid, uuid, text, text, text, boolean);
-- create or replace function public.save_card_lead(
--   p_card_id uuid,
--   p_expected_owner uuid,
--   p_name text,
--   p_email text,
--   p_phone text,
--   p_company text,
--   p_note text,
--   p_card_unverified boolean,
--   p_consent_version text,
--   p_notify boolean,
--   p_visitor_token_hash text
-- ) returns boolean
-- language plpgsql
-- security invoker
-- set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_card public.cards;
--   v_lead_id uuid;
--   v_session_id uuid;
-- begin
--   -- The card's advisory lock first, as in removal, purge, release, void and registration:
--   -- nothing below can then wait on a session that one of them already holds.
--   perform public.lock_card(p_card_id);
--   perform public.lock_session(id) from public.sessions
--    where card_id = p_card_id and status = 'active' order by id;
--   perform 1 from public.sessions where card_id = p_card_id and status = 'active' for share;
--
--   -- Serialize with ops_reassign_card before checking the owner resolved by the route.
--   select * into v_card from public.cards where id = p_card_id for update;
--   if not found or v_card.user_id is distinct from p_expected_owner then
--     raise exception 'card_owner_changed' using errcode = 'P0001';
--   end if;
--
--   if v_card.prospect_details_removed then
--     raise exception 'card_removed' using errcode = 'P0002';
--   end if;
--
--   -- All locks held: choose the live session now (registration takes the advisory lock too, so
--   -- none can appear between the lookups).
--   select id into v_session_id from public.sessions
--    where card_id = p_card_id and status = 'active'
--      and (
--        (prospect_visit_token_hash is null and prospect_answer_token_hash is null)
--        or (p_visitor_token_hash is not null
--            and p_visitor_token_hash in (prospect_visit_token_hash, prospect_answer_token_hash))
--      )
--    for share;
--
--   insert into public.card_leads (
--     user_id, card_id, name, email, phone, company, note, card_unverified, consent_version,
--     visitor_token_hash, session_id
--   ) values (
--     v_card.user_id, p_card_id, p_name, p_email, p_phone, p_company, p_note, p_card_unverified,
--     p_consent_version, p_visitor_token_hash, v_session_id
--   )
--   on conflict (card_id, email) do nothing
--   returning id into v_lead_id;
--
--   if v_lead_id is not null and p_notify then
--     insert into public.jobs (type, user_id, lead_id)
--     values ('notify_card_lead', v_card.user_id, v_lead_id);
--   end if;
--   return v_lead_id is not null;
-- end $fn$;
-- drop function public.session_has_contact(uuid);
-- END ROLLBACK

set local lock_timeout = '5s';

-- Contact details left on a prospect page. Three rules live here, not in the app:
--   1. whose lead this is: a forwarded link must never take over, redirect or remove a lead;
--   2. the wording agreed to is stored in the same transaction as the contact;
--   3. answers are merged under the lock, so a second form never wipes what the first one saved.
-- Additive: the old build calls none of the new functions.

-- Whether anyone, the rep or a visitor, has already put a contact on this lead.
create function public.session_has_contact(p_session_id uuid)
returns boolean
language sql stable security definer set search_path = public, pg_temp
as $fn$
  select exists (
    select 1 from public.sessions s
     where s.id = p_session_id
       and (s.prospect_consent_at is not null
            or coalesce(btrim(s.prospect_email), '') <> ''
            or coalesce(btrim(s.prospect_phone), '') <> ''
            or coalesce(btrim(s.prospect_submitted_email), '') <> ''
            or coalesce(btrim(s.prospect_submitted_phone), '') <> '')
  ) or exists (select 1 from public.card_leads where session_id = p_session_id)
    or exists (select 1 from public.prospect_requests
                where session_id = p_session_id and status = 'open');
$fn$;

-- May this browser put its contact on this lead?
--   owner            it already did, so it may change it
--   open             nobody has, and nothing says the lead is someone else's
--   details_needed   the lead is, or may be, someone else's: save them as a contact of their own
--   answers_changed  a Phone Card visitor has already agreed once
--   gone             no such live lead
-- A Phone Card visitor holds that card's own screen cookie, so no visit proof is asked for.
create function public.prospect_contact_claim(
  p_session_id uuid,
  p_user_id uuid,
  p_answer_token_hash text,
  p_visit_token_hash text,
  p_request_token_hash text,
  p_screen boolean
) returns text
language plpgsql stable security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null;
  if not found then return 'gone'; end if;

  if p_screen then
    return case when v_session.prospect_consent_at is null then 'open' else 'answers_changed' end;
  end if;
  if v_session.prospect_answer_token_hash = p_answer_token_hash then return 'owner'; end if;
  -- Another browser gave these details. Even the first visitor must not take over its proof.
  if v_session.prospect_answer_token_hash is not null
     or v_session.prospect_consent_at is not null then
    return 'details_needed';
  end if;
  if v_session.prospect_visit_token_hash is not null then
    return case when v_session.prospect_visit_token_hash = p_visit_token_hash
                then 'open' else 'details_needed' end;
  end if;
  -- No visit was ever recorded. What this same browser left another way is still its own.
  if public.session_has_contact(p_session_id)
     and not exists (select 1 from public.card_leads
                      where session_id = p_session_id
                        and visitor_token_hash = p_answer_token_hash)
     and not exists (select 1 from public.prospect_requests
                      where session_id = p_session_id and status = 'open'
                        and requester_token_hash = p_request_token_hash) then
    return 'details_needed';
  end if;
  return 'open';
end $fn$;

-- New answers first; an earlier answer stays unless the same question was answered again.
create function public.merge_prospect_answers(p_stored jsonb, p_new jsonb)
returns jsonb
language sql immutable set search_path = public, pg_temp
as $fn$
  select jsonb_agg(answer order by part, n) from (
    select 1 as part, n, answer
      from jsonb_array_elements(coalesce(p_new, '[]'::jsonb)) with ordinality t(answer, n)
    union all
    select 2, n, answer
      from jsonb_array_elements(coalesce(p_stored, '[]'::jsonb)) with ordinality t(answer, n)
     where not exists (select 1 from jsonb_array_elements(coalesce(p_new, '[]'::jsonb)) a
                        where a ->> 'label' = answer ->> 'label')
  ) merged;
$fn$;

-- Saves the contact, the agreement (wording and place) and any answers, together or not at all.
-- Returns 'saved', a refusal from prospect_contact_claim, 'answers_changed' when the rep edited
-- the lead meanwhile, or 'answers_too_long'. Nothing is written unless it returns 'saved'.
create function public.save_prospect_contact(
  p_session_id uuid,
  p_user_id uuid,
  p_answer_token_hash text,
  p_visit_token_hash text,
  p_request_token_hash text,
  p_screen boolean,
  p_email text,
  p_phone text,
  p_answers jsonb,
  p_consent_version text,
  p_source text,
  p_details_revision integer
) returns text
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_claim text;
  v_answers jsonb;
begin
  if coalesce(p_email, p_phone) is null or coalesce(p_consent_version, '') = '' then
    raise exception 'contact_and_consent_required' using errcode = '22023';
  end if;
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null for update;
  if not found then return 'gone'; end if;
  if p_details_revision is not null
     and (v_session.details_revision <> p_details_revision
          or (v_session.details_revision = 0 and v_session.details_completed_at is null)) then
    return 'answers_changed';
  end if;
  v_claim := public.prospect_contact_claim(
    p_session_id, p_user_id, p_answer_token_hash, p_visit_token_hash, p_request_token_hash, p_screen);
  if v_claim not in ('owner', 'open') then return v_claim; end if;

  v_answers := public.merge_prospect_answers(v_session.prospect_form_answers, p_answers);
  if pg_column_size(v_answers) >= 8192 then return 'answers_too_long'; end if;

  -- The kind of contact they did not give this time is kept, like every other earlier answer.
  update public.sessions
     set prospect_answer_token_hash = p_answer_token_hash,
         prospect_submitted_email = coalesce(p_email, prospect_submitted_email),
         prospect_submitted_phone = coalesce(p_phone, prospect_submitted_phone),
         prospect_form_answers = v_answers,
         prospect_consent_at = now()
   where id = p_session_id;
  -- No personal data here; it is erased with the lead.
  insert into public.session_events (session_id, type, meta)
  values (p_session_id, 'contact_captured', jsonb_build_object(
    'email_supplied', p_email is not null,
    'consent_version', p_consent_version, 'consent_at', now(), 'source', p_source));
  return 'saved';
end $fn$;

-- The optional extras, from the browser that already gave its contact. The channel is written
-- only where the rep has not chosen one, and only if it works with what the person gave.
create function public.add_prospect_answers(
  p_session_id uuid,
  p_user_id uuid,
  p_answer_token_hash text,
  p_screen boolean,
  p_answers jsonb,
  p_channel text
) returns text
language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_answers jsonb;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
     and prospect_answer_token_hash = p_answer_token_hash
     and prospect_consent_at is not null for update;
  if not found then return 'gone'; end if;
  -- On a Phone Card these can be added once; after that the lead is closed to the visitor.
  if p_screen and jsonb_array_length(coalesce(v_session.prospect_form_answers, '[]'::jsonb)) > 0 then
    return 'answers_changed';
  end if;
  if p_channel is not null and not (
    (p_channel = 'email' and v_session.prospect_submitted_email is not null)
    or (p_channel in ('whatsapp', 'call', 'text') and v_session.prospect_submitted_phone is not null)
  ) then
    return 'channel_not_offered';
  end if;

  v_answers := public.merge_prospect_answers(v_session.prospect_form_answers, p_answers);
  if pg_column_size(v_answers) >= 8192 then return 'answers_too_long'; end if;
  update public.sessions
     set prospect_form_answers = v_answers,
         preferred_channel = coalesce(preferred_channel, p_channel)
   where id = p_session_id;
  return 'saved';
end $fn$;

-- The same as before, with one difference: with no visit recorded, a shared contact is tied to the
-- live lead only if that lead has no contact yet (or has this very email). Otherwise it stands on
-- its own, so a stranger's name never appears on someone else's lead.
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
       (prospect_visit_token_hash is null and prospect_answer_token_hash is null
        and (not public.session_has_contact(id)
             or lower(btrim(prospect_email)) = lower(btrim(p_email))))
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

revoke execute on function public.session_has_contact(uuid) from public, anon, authenticated;
grant execute on function public.session_has_contact(uuid) to service_role;
revoke execute on function public.merge_prospect_answers(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.merge_prospect_answers(jsonb, jsonb) to service_role;
revoke execute on function public.prospect_contact_claim(uuid, uuid, text, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.prospect_contact_claim(uuid, uuid, text, text, text, boolean)
  to service_role;
revoke execute on function public.save_prospect_contact(
  uuid, uuid, text, text, text, boolean, text, text, jsonb, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.save_prospect_contact(
  uuid, uuid, text, text, text, boolean, text, text, jsonb, text, text, integer) to service_role;
revoke execute on function public.add_prospect_answers(uuid, uuid, text, boolean, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.add_prospect_answers(uuid, uuid, text, boolean, jsonb, text)
  to service_role;
