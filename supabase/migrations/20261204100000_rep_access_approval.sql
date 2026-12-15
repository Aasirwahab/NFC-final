-- INSIGNAR — invitation-only early access.
--
-- Until launch nobody uses the rep app without approval. A person asks for access
-- through the existing form (a row in early_access_requests); staff approve them
-- in the ops console, or invite someone directly (which creates an approved row).
-- Staff emails (STAFF_EMAILS) never need a row.
--
--   * approved_at / approved_by: set by staff actions only (service role).
--     approved_by is the staff email, or 'backfill' for the rows created below.
--     Revoking approval sets approved_at back to null.
--   * Lookups are by email, which is already uniquely indexed, so no extra index
--     is needed for the one-row check the app makes per request.
--   * The table stays service-role only: nothing here is readable by anon or
--     authenticated, even though the new columns decide who may use the app.

alter table public.early_access_requests
  add column approved_at timestamptz,
  add column approved_by text
    check (approved_by is null or char_length(approved_by) between 1 and 254);

-- Existing reps with confirmed, active accounts keep access.
-- distinct on: auth.users can hold two rows with the same address (SSO, soft
-- deletes), and ON CONFLICT DO UPDATE may not touch one row twice.
insert into public.early_access_requests (name, email, ref, approved_at, approved_by)
select distinct on (lower(u.email)) coalesce(
         nullif(left(btrim(coalesce(p.full_name, '')), 120), ''),
         nullif(left(split_part(lower(u.email), '@', 1), 120), ''),
         'Existing rep'
       ),
       lower(u.email),
       'backfill',
       now(),
       'backfill'
  from auth.users u
  left join public.profiles p on p.id = u.id
 where u.email is not null
   and char_length(u.email) between 3 and 254
   and u.email_confirmed_at is not null
   and (u.banned_until is null or u.banned_until <= now())
   and to_jsonb(u)->>'deleted_at' is null
 order by lower(u.email), u.created_at asc, u.id
on conflict (email) do update
  set approved_at = coalesce(public.early_access_requests.approved_at, excluded.approved_at),
      approved_by = coalesce(public.early_access_requests.approved_by, excluded.approved_by);

-- The ops list shows the newest requests first and the pending ones are the ones
-- staff act on.
create index early_access_pending
  on public.early_access_requests (created_at desc)
  where approved_at is null;

-- Re-state the lock so a later grant cannot quietly widen it.
revoke all on public.early_access_requests from public, anon, authenticated;
