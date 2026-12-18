-- Only an untouched physical card may be reused. Recheck under the session tree lock.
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
     and last_viewed_at is null
     and prospect_visit_token_hash is null
     and prospect_answer_token_hash is null
     and prospect_consent_at is null
     and prospect_form_answers is null
     and coalesce(cardinality(prospect_picked_problems), 0) = 0
     and coalesce(cardinality(problems), 0) = 0
     and chat_response_count = 0
     and followup_sent_at is null
     and followup_outcome is null
     and coalesce(btrim(concat(prospect_name, prospect_company, prospect_email,
       prospect_phone, linkedin_url, prospect_website, prospect_submitted_email,
       prospect_submitted_phone, memorable_info, custom_problems, rep_pitch,
       pitch_guidance)), '') = ''
     and not exists (select 1 from public.card_leads where session_id = p_session_id)
     and not exists (select 1 from public.bookings where session_id = p_session_id)
     and not exists (select 1 from public.prospect_requests where session_id = p_session_id)
  returning * into v_session;

  if not found then
    raise exception 'card_not_releasable' using errcode = 'P0002';
  end if;

  -- A card goes back to stock clean: the next session must never inherit a removal.
  update public.cards set status = 'available', prospect_details_removed = false
   where id = v_session.card_id and user_id = p_user_id
     and status = 'assigned' and screen_issued_at is null
     and not prospect_details_removed;
  if not found then
    raise exception 'card_not_releasable' using errcode = 'P0002';
  end if;

  update public.jobs
     set status = 'dead', last_error = 'card_released'
   where session_id = p_session_id and status in ('queued','running');

  insert into public.session_events(session_id, type)
  values (p_session_id, 'released');

  return v_session;
end $fn$;

revoke execute on function public.release_card(uuid, uuid) from public, anon, authenticated;
grant execute on function public.release_card(uuid, uuid) to service_role;
