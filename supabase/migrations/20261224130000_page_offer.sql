-- BEGIN ROLLBACK
-- drop function public.save_page_contact(text, uuid, uuid, text, text, text, boolean, text, text, boolean, text, text, text, jsonb);
-- alter table public.card_leads drop column source_session_id;
-- drop index public.playbook_one_default;
-- alter table public.playbook_entries drop column headline, drop column price, drop column is_default;
-- END ROLLBACK
set local lock_timeout = '5s';

-- Existing playbook_owner policy and table grants cover the new columns.
alter table public.playbook_entries
  add column headline text check (char_length(btrim(headline)) between 1 and 100),
  add column price text check (char_length(btrim(price)) between 1 and 100),
  add column is_default boolean not null default false;
create unique index playbook_one_default on public.playbook_entries(user_id) where is_default;

-- Separate visitors never count as the session's contact. Erase them with the
-- source lead, or independently by their existing visitor_token_hash.
alter table public.card_leads add column source_session_id uuid references public.sessions(id) on delete cascade;
create index card_leads_source_session on public.card_leads(source_session_id);

-- Keep proof, ownership and erasure checks under the same locks as the write.
create function public.save_page_contact(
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
  perform public.lock_card(c.id);
  if p_session_id is not null then
    perform public.lock_session(p_session_id);
    select * into s from public.sessions where id = p_session_id and card_id = c.id
      and user_id = p_user_id and status = 'active' and erasure_requested_at is null for update;
    if not found then return '{"status":"gone"}'; end if;
    proven := public.prospect_contact_claim(s.id, p_user_id, p_answer_token_hash,
      p_visit_token_hash, p_requester_token_hash, p_screen) in ('owner', 'open')
      or p_screen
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
    if outcome <> 'details_needed' then return jsonb_build_object('status', outcome); end if;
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
revoke execute on function public.save_page_contact(text, uuid, uuid, text, text, text, boolean, text, text, boolean, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.save_page_contact(text, uuid, uuid, text, text, text, boolean, text, text, boolean, text, text, text, jsonb) to service_role;
