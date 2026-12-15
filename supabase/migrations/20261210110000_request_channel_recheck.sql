-- BEGIN ROLLBACK
-- alter table public.profiles drop constraint profiles_followup_prefs_phone_check;
-- Then restore replace_prospect_request from 20261209097000_erasure_review_fixes.sql.
-- END ROLLBACK

set local lock_timeout = '5s';

-- Phone off and "call is not in channels" always agree (the app writes them together). A
-- contradictory row would expose tel: and the vCard phone while the request route refuses Call.
-- The earlier CHECK allowed contradictions, so rows are reconciled first, keeping Phone off
-- wherever the rep's list hides it: Phone off with 'call' listed loses 'call'; Phone on with no
-- 'call' in the list becomes Phone off.
update public.profiles
   set followup_prefs = jsonb_set(
         followup_prefs, '{channels}',
         coalesce((select jsonb_agg(e order by n)
                     from jsonb_array_elements(followup_prefs -> 'channels') with ordinality t(e, n)
                    where e <> '"call"'::jsonb), '[]'::jsonb))
 where followup_prefs is not null
   and (followup_prefs ->> 'phone_off')::boolean
   and followup_prefs -> 'channels' @> '"call"'::jsonb;
update public.profiles
   set followup_prefs = jsonb_set(followup_prefs, '{phone_off}', 'true'::jsonb)
 where followup_prefs is not null
   and not (followup_prefs ->> 'phone_off')::boolean
   and not (followup_prefs -> 'channels' @> '"call"'::jsonb);

alter table public.profiles
  add constraint profiles_followup_prefs_phone_check check (
    followup_prefs is null
    or (followup_prefs ->> 'phone_off')::boolean
       = not (followup_prefs -> 'channels' @> '"call"'::jsonb)
  ) not valid;
alter table public.profiles validate constraint profiles_followup_prefs_phone_check;

-- A prospect's request is checked against the rep's CURRENT channels inside the write, while the
-- profile row is held FOR SHARE. A Settings save updates that row, so it either commits first (the
-- request sees it) or waits for the request to commit. The route's earlier check is only a fast
-- refusal. Null prefs mean the app defaults: LinkedIn, WhatsApp and Email, Phone off.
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
