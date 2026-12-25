-- Rep-only wording lives on the session, so erasure and retention remove it
-- with that lead. Rollback: switch NEEDS_SUMMARY_ENABLED off, then restore the
-- previous app. Keep the column to preserve edits. To remove it permanently:
--   drop function public.save_needs_summary(uuid, uuid, int, uuid, text, text);
--   alter table public.sessions drop column needs_summary;

alter table public.sessions add column needs_summary jsonb;

alter table public.sessions add constraint sessions_needs_summary_shape check (
  needs_summary is null or (
    jsonb_typeof(needs_summary) = 'object'
    and (needs_summary - array['version', 'asked', 'worry', 'next']) = '{}'::jsonb
    and coalesce(needs_summary->>'version', '') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    and (not needs_summary ? 'asked' or
      (jsonb_typeof(needs_summary->'asked') = 'string' and char_length(needs_summary->>'asked') between 1 and 240))
    and (not needs_summary ? 'worry' or
      (jsonb_typeof(needs_summary->'worry') = 'string' and char_length(needs_summary->>'worry') between 1 and 240))
    and (not needs_summary ? 'next' or
      (jsonb_typeof(needs_summary->'next') = 'string' and char_length(needs_summary->>'next') between 1 and 240))
  )
);

create function public.save_needs_summary(
  p_session_id uuid,
  p_user_id uuid,
  p_revision int,
  p_version uuid,
  p_line text,
  p_text text
) returns text
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_revision int;
  v_summary jsonb;
begin
  if p_line is null or p_line not in ('asked', 'worry', 'next')
     or (p_text is not null and (char_length(p_text) > 240 or p_text ~ '^[[:space:]]*$')) then
    return 'invalid';
  end if;

  perform public.lock_session_tree(p_session_id);
  select details_revision, coalesce(needs_summary, '{}'::jsonb) into v_revision, v_summary
    from public.sessions
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null
    for update;
  if not found then return 'missing'; end if;
  if v_revision is distinct from p_revision
     or v_summary->>'version' is distinct from p_version::text then
    return 'conflict';
  end if;

  -- Even clearing the last line advances the version, fencing older editors.
  v_summary := (v_summary - p_line) || jsonb_build_object('version', gen_random_uuid());
  if p_text is not null then
    v_summary := v_summary || jsonb_build_object(p_line, p_text);
  end if;
  update public.sessions set needs_summary = v_summary where id = p_session_id;
  return 'saved';
end $fn$;

revoke execute on function public.save_needs_summary(uuid, uuid, int, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.save_needs_summary(uuid, uuid, int, uuid, text, text)
  to service_role;
