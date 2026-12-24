-- Timestamp the attendee's affirmative email handover; clear it if the address changes.
alter table public.sessions add column capture_email_shared_at timestamptz;

create function public.clear_capture_email_consent() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.prospect_email is distinct from old.prospect_email then
    new.capture_email_shared_at := null;
  end if;
  return new;
end $$;
create trigger clear_capture_email_consent
before update of prospect_email on public.sessions
for each row execute function public.clear_capture_email_consent();
revoke execute on function public.clear_capture_email_consent() from public, anon, authenticated;

-- A joined capture has one live lead. Keep the second capture's original details
-- as private history on that lead, including values that conflict with the first.
create table public.joined_lead_captures (
  source_id uuid primary key,
  session_id uuid not null references public.sessions(id) on delete cascade,
  save_id uuid not null,
  captured_at timestamptz not null,
  event_id uuid references public.events(id) on delete set null,
  details jsonb not null
);
create index joined_lead_captures_session on public.joined_lead_captures(session_id, captured_at);
create index joined_lead_captures_event on public.joined_lead_captures(event_id);
alter table public.joined_lead_captures enable row level security;
revoke all on public.joined_lead_captures from public, anon, authenticated;
grant select, insert on public.joined_lead_captures to service_role;

create function public.same_capture_contact(p_lead public.sessions, p_details jsonb)
returns boolean language sql immutable set search_path = public, pg_temp as $$
  select coalesce(
    lower(p_details->>'prospect_email') in (lower(p_lead.prospect_email), lower(p_lead.prospect_submitted_email))
    or nullif(regexp_replace(p_details->>'prospect_phone', '[^+0-9]', '', 'g'), '') in (
      nullif(regexp_replace(p_lead.prospect_phone, '[^+0-9]', '', 'g'), ''),
      nullif(regexp_replace(p_lead.prospect_submitted_phone, '[^+0-9]', '', 'g'), '')
    )
    or regexp_replace(lower(p_details->>'linkedin_url'), '^https?://([^/]+\.)?linkedin\.com/in/([^/?#]+).*$','\2')
     = regexp_replace(lower(p_lead.linkedin_url), '^https?://([^/]+\.)?linkedin\.com/in/([^/?#]+).*$','\2'),
    false
  );
$$;

create function public.save_captured_details(
  p_session_id uuid, p_user_id uuid, p_details jsonb, p_enqueue boolean,
  p_expected_revision integer, p_save_id uuid, p_join uuid default null
) returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  source public.sessions;
  target public.sessions;
  saved public.sessions;
  match_id uuid;
  v_joined_id uuid;
  merged jsonb := p_details - 'capture_email_shared';
  shared_email boolean := coalesce(p_details->>'capture_email_shared' = 'true', false)
    and nullif(p_details->>'prospect_email','') is not null;
  field text;
  topic text;
  tags text[];
begin
  -- A rep's concurrent first saves must see each other. The existing writer
  -- still owns card/session locks and revision checks for the actual edit.
  perform pg_advisory_xact_lock(hashtextextended('capture:' || p_user_id::text, 0));
  if p_join is not null then
    select c.session_id into v_joined_id
      from public.joined_lead_captures c join public.sessions s on s.id = c.session_id
      where c.source_id = p_session_id and c.session_id = p_join and c.save_id = p_save_id
        and s.user_id = p_user_id and s.status = 'active' and s.erasure_requested_at is null;
    if found then return jsonb_build_object('joinedId', v_joined_id); end if;
  end if;

  perform public.lock_session_tree(p_session_id);
  select * into source from public.sessions
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null for update;
  if not found then
    -- The existing writer distinguishes a permanent removal from an unknown id.
    perform public.save_session_details(p_session_id,p_user_id,p_details,p_enqueue,p_expected_revision,p_save_id);
  end if;

  -- Handed-out cards stay tied to the recipient. An offline photo may have
  -- already synced a blank lead by the time the rep can read its contact text.
  if source.details_revision = p_expected_revision and source.card_id is null
     and source.followup_sent_at is null and source.followup_outcome is null
     and source.first_viewed_at is null and source.details_completed_at is null
     and source.prospect_name is null and source.prospect_email is null
     and source.prospect_phone is null and source.linkedin_url is null
     and source.prospect_submitted_email is null and source.prospect_submitted_phone is null then
    select s.id into match_id from public.sessions s
      where s.user_id = p_user_id and s.id <> p_session_id and s.status = 'active'
        and s.erasure_requested_at is null
        and public.same_capture_contact(s,p_details)
        and (s.card_id is null or exists (
          select 1 from public.cards c where c.id = s.card_id and not c.prospect_details_removed
        ))
      order by (s.id = p_join) desc nulls last, (s.followup_sent_at is not null) desc,
        s.registered_at, s.id limit 1;
    if match_id is not null then
      perform public.lock_session_tree(match_id);
      select * into target from public.sessions s
        where s.id = match_id and s.user_id = p_user_id and s.status = 'active'
          and s.erasure_requested_at is null and public.same_capture_contact(s,p_details)
          and (s.card_id is null or exists (
            select 1 from public.cards c where c.id = s.card_id and not c.prospect_details_removed
          ))
        for update;
    end if;
    if target.id is not null and p_join is null then
      return jsonb_build_object('duplicate', jsonb_build_object(
        'id', target.id, 'name', coalesce(target.prospect_name, target.prospect_company, 'Contact')));
    end if;
  end if;

  if p_join is null then
    saved := public.save_session_details(p_session_id,p_user_id,p_details,p_enqueue,p_expected_revision,p_save_id);
    if shared_email and saved.prospect_email = p_details->>'prospect_email' then
      update public.sessions set capture_email_shared_at = coalesce(capture_email_shared_at, now())
        where id = saved.id
        returning * into saved;
    end if;
    return jsonb_build_object('session', to_jsonb(saved));
  end if;

  if target.id is distinct from p_join then
    raise exception 'capture_match_changed' using errcode = 'P5A05';
  end if;

  foreach field in array array['prospect_name','prospect_company','prospect_email',
      'prospect_phone','prospect_website','linkedin_url','niche'] loop
    if nullif(to_jsonb(target)->>field, '') is not null then
      merged := jsonb_set(merged, array[field], to_jsonb(target)->field);
    end if;
  end loop;
  foreach field in array array['custom_problems','memorable_info'] loop
    topic := nullif(concat_ws(E'\n\n', nullif(to_jsonb(target)->>field,''),
      case when to_jsonb(target)->>field is distinct from p_details->>field
        then nullif(p_details->>field,'') end), '');
    if length(topic) > (case when field = 'custom_problems' then 1000 else 500 end) then
      topic := to_jsonb(target)->>field;
    end if;
    merged := jsonb_set(merged,array[field],coalesce(to_jsonb(topic),'null'::jsonb));
  end loop;
  select array_agg(tag order by first_seen) into tags from (
    select tag, min(ordinality) as first_seen
    from unnest(coalesce(target.problems,'{}') ||
      array(select jsonb_array_elements_text(coalesce(p_details->'problems','[]'))))
      with ordinality as t(tag, ordinality)
    group by tag order by min(ordinality) limit 5
  ) combined;
  merged := jsonb_set(merged,'{problems}',to_jsonb(coalesce(tags,'{}')));

  -- A pre-conversation card can already have contact info from the visitor.
  -- The existing writer requires a topic for that card. Keep its original row
  -- intact in that case and preserve the new capture as an explicit history entry.
  if (target.card_id is null or cardinality(coalesce(tags,'{}')) > 0
      or nullif(merged->>'custom_problems','') is not null)
      and exists (
        select 1 from jsonb_each(merged) m
        where coalesce(m.value, 'null') is distinct from coalesce(to_jsonb(target)->m.key,'null')
      ) then
    perform public.save_session_details(target.id,p_user_id,merged,p_enqueue,
      target.details_revision,p_save_id,true);
  end if;
  if shared_email then
    update public.sessions set capture_email_shared_at = coalesce(capture_email_shared_at, now())
      where id = target.id and prospect_email = p_details->>'prospect_email';
  end if;
  insert into public.joined_lead_captures(source_id, session_id, save_id, captured_at, event_id, details)
    values (source.id, target.id, p_save_id, source.registered_at, source.event_id, p_details);
  delete from public.sessions where id = source.id;
  return jsonb_build_object('joinedId', target.id);
end $$;

revoke execute on function public.same_capture_contact(public.sessions,jsonb),
  public.save_captured_details(uuid,uuid,jsonb,boolean,integer,uuid,uuid) from public,anon,authenticated;
grant execute on function public.same_capture_contact(public.sessions,jsonb),
  public.save_captured_details(uuid,uuid,jsonb,boolean,integer,uuid,uuid) to service_role;
