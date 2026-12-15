-- INSIGNAR: turning "review each page before it goes live" ON must not hide pages
-- that are already live, and the setting and the approvals must change together.
-- Called when the rep switches the setting on (it was off, so every finished page is
-- live): in ONE transaction, every finished (completed or failed-to-template),
-- still-active session whose approval is missing or belongs to an older revision is
-- approved at its current details_revision, exactly as if the rep had approved it, and
-- profiles.review_before_live becomes true. Pitches produced afterwards bump
-- details_revision and wait for the rep as usual (heldForReview in lib/domain/render-state.ts).
create function public.enable_review_before_live(p_user_id uuid)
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
     and s.status = 'active'
     and s.enrichment_status in ('completed', 'failed')
     and s.pitch_approved_revision is distinct from s.details_revision;
  get diagnostics v_count = row_count;

  update public.profiles set review_before_live = true where id = p_user_id;
  return v_count;
end $fn$;

revoke all on function public.enable_review_before_live(uuid) from public, anon, authenticated;
grant execute on function public.enable_review_before_live(uuid) to service_role;
