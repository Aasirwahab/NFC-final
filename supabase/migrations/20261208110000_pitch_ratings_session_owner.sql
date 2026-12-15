-- Isolation finding (second layer only): pitch_ratings_owner
-- (20260922090000_rep_pitch_review.sql:48) checked user_id alone, so with a grant a rep
-- could insert a rating that hangs off ANOTHER rep's session. No grant exists today
-- (T-017) and the app writes through rate_pitch (service role), so this only closes the
-- backstop. The new check also requires the session to belong to the caller.
--
-- Rollback: recreate the policy from 20260922090000_rep_pitch_review.sql.

drop policy pitch_ratings_owner on public.pitch_ratings;

-- Ownership of the session is part of USING as well as WITH CHECK, so a historical row
-- that already hangs off another rep's session (user_id of one rep, session of another)
-- is invisible and immutable to both.
create policy pitch_ratings_owner on public.pitch_ratings
  to authenticated
  using (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.sessions s
       where s.id = pitch_ratings.session_id
         and s.user_id = (select auth.uid())
    )
  )
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.sessions s
       where s.id = pitch_ratings.session_id
         and s.user_id = (select auth.uid())
    )
  );
