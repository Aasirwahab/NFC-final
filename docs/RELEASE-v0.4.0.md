# Release v0.4.0 runbook (draft, slice 1)

> Applied to production on 2026-12-14: all 36 pending migrations (v0.3.0 steps 1-33 and slice-1 steps 1-3) recorded, 82 in total, last `20261214130000`; released with #56. Feature switches: `PLAN_PITCH_ENABLED` and `PERSON_ENRICH_ENABLED` on; `FOLLOWUP_COMPOSER_ENABLED` and `PITCH_V13_ENABLED` off.

Applies after every v0.3.0 step (`docs/RELEASE-v0.3.0.md`) is live.

## 1. Migrations

| #   | File                                 | When          | What                                                                                                                                                                                                                                                   |
| --- | ------------------------------------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `20261214090000_followup_composer`   | before deploy | Follow-up drafts per lead + channel (email, WhatsApp, SMS, LinkedIn), draft versions, outcome events, reminders; backfills old drafts and sent/replied markers; replaces `save_followup_draft`. Additive for the old build. Needs `lock_session_tree`. |
| 2   | `20261214120000_followup_model_safe` | before deploy | Adds the `model_safe` revision status so older AI drafts (which may contain custom problem text) are never sent to the model again. Additive; rollback-safe.                                                                                           |
| 3   | `20261214130000_staff_alerts`        | before deploy | System alerts card on /ops: `staff_alerts` table (service-only, RLS on) and `record_staff_alert()`. Additive; the old build never touches it.                                                                                                          |

Apply all three in timestamp order (090000, 120000, 130000) before deploying. It adds the model-safe revision status used to protect older drafts; rolling the app back is safe with the expanded check.

Step 1 drops and re-adds the `followup_drafts` channel check and swaps its unique index from `(session_id)` to `(session_id, channel)`; `followup_drafts` is small, run it with the file's `lock_timeout = '5s'` in one transaction. Its new foreign keys briefly lock writes to `sessions`, `bookings` (trigger) and `auth.users`. The file has a `BEGIN ROLLBACK` header; rolling back keeps only the oldest draft per lead.

The v0.3 build keeps working on the new schema: it never reads the new tables, `save_followup_draft` keeps its signature, and `mark_followup_sent` still updates `followup_drafts.sent_at`.

## 2. Kill switch

`PITCH_V13_ENABLED` (default off; needs `PLAN_PITCH_ENABLED`). Off: the v12 plan-first pitch, unchanged. Stays OFF until the blind re-test after bb924259 passes. Caps: `PITCH_V13_MAX_CALLS_PER_LEAD` (8), `PITCH_V13_MAX_CALLS_PER_ACCOUNT_DAY` (300); a cap hit or counter-store failure falls back to v12 and raises `pitch_v13_cap_reached`.

`FOLLOWUP_COMPOSER_ENABLED` (default off). Off: the v0.3 Reach by dock, no Today reminders, and `POST /api/sessions/[id]/followup/compose` answers 404. Turn it on per environment after the migration; turn it off to fall back during an event. Reminders already set stay in the database and reappear when it is on again.

## 2b. Rolling the app back to v0.3 after the composer was on

The migration stays (it is additive), but once reps used the composer a lead can hold several `followup_drafts` rows (one per channel, including WhatsApp and Text). The v0.3 build reads one row per lead, would list every channel's draft on Today, and its `mark_followup_sent` marks all of them sent. The old build cannot be changed, so run this once, after setting `FOLLOWUP_COMPOSER_ENABLED=false` and before the v0.3 build serves traffic. It keeps each lead's newest LinkedIn or email draft (carrying over "sent"), and removes the other channels' drafts with their versions, reminders and hand-off history (all cascade). Re-run it if the composer was turned on again in between.

```sql
update public.followup_drafts k
   set sent_at = s.sent_at
  from (select session_id, max(sent_at) as sent_at from public.followup_drafts group by session_id) s
 where k.session_id = s.session_id and k.sent_at is null and s.sent_at is not null;

delete from public.followup_drafts
 where id not in (
   select distinct on (session_id) id from public.followup_drafts
    where channel in ('linkedin', 'email')
    order by session_id, generated_at desc, id);
```

Chosen over changing the read path because the code that needs the fix is the old build, which we cannot patch. The SQL is covered by `tests/integration/followup-composer.test.ts`. Outcomes recorded as replied or booked stay on the lead and are not touched.

## 3. Not in this slice

Reminder email (waits for Resend DNS), legal pack (Art. 14 notice, PECR opt-out line), a refine spend ledger in money (rewrites are capped by count: `FOLLOWUP_REFINE_DAILY_PER_REP`, default 30, and `FOLLOWUP_REFINE_DAILY_ACCOUNT`, default 300 across all reps; 0 turns rewrites off), and the Mention button (hidden until it can use approved evidence with a stored source).

LinkedIn hand-off opens the link the rep saved and needs no paid lookup. With `PERSON_ENRICH_ENABLED` and `APIFY_TOKEN` set, a lookup that finds another name blocks it until the rep confirms the person.

## Pending follow-up after v0.4.0 · Physical card returns

Apply `20261218151000_guard_card_return.sql` after the three migrations above and before enabling the revised return flow. It replaces the service-only `release_card` function without changing its signature. Keep this guard in place if the UI rolls back.

In staging, register and return an untouched physical test card. Confirm it can be registered again. Repeat with a partially saved name, a page open and a retired card on separate fixtures. Each refusal must leave the session and card unchanged. Do not reuse any code that has been shared.

## Pending follow-up · Explicit profile retry

Apply `20261218154500_profile_retry.sql` before deploying the retry control. Confirm the staff system checks for the LinkedIn switch and provider key on the deployed revision. A green pitch health check does not exercise profile lookup. On an approved test lead, verify one current LinkedIn URL, one queued fetch and the resulting match. A repeated tap must not create another live job. Never copy credentials into logs. To pause lookups, disable the profile switch and redeploy. Keep the service-only RPC while the retry UI is deployed.

## Pending follow-up · Adding people with no signal

Apply `20261222090000_offline_capture.sql` before deploying the build that saves new people on the phone. It adds deletion markers so a late save cannot bring back a deleted lead. On an approved test account, delete a lead and confirm that a late save for it returns `410 lead_deleted`. Keep the markers in place if the app build rolls back.

Apply `20261222100000_match_manual_booking.sql` next, before deploying the Cal.com webhook that passes the organizer email. If the database change must roll back, first roll back the webhook to the seven-argument call, then run the migration's rollback.

```sql
drop function public.record_booking(text, text, uuid, timestamptz, text, text, text, text);
```

Apply `20261223090000_pitch_style.sql` before setting `PITCH_V14_ENABLED=true`. It adds three writing styles and an optional writing sample to rep profiles; saved tones keep their meaning. Leave the switch off until the 30-lead blind test (`scripts/pitch-v14-test.ts`) has clearly passed. To go back, turn the switch off and redeploy: the new styles then map to the nearest old tone.

## Follow-up hand-off check

Apply `20261224090000_check_handoff_ask.sql` before deploying the composer that sends the expected ask. The migration checks the ask under the session lock before recording a hand-off. To remove the function, roll back the app build before running the migration's rollback.

## Pending follow-up · Contact details left on a prospect page

Apply `20261224120000_quick_capture.sql` before deploying the build with the one-field contact form. Both contact forms save through it, so without it they answer 503. It adds service-only functions that decide whose lead a contact belongs to, keep earlier answers and store the agreed wording together with the contact. It also changes `save_card_lead`, with the same signature: a shared contact is no longer tied to a lead that already has somebody's contact. The old build works with it applied. To go back, redeploy the old build first, then run the rollback block at the top of the file.

| Migration                       | Order and checks                                                                                                                                                                                               | Rollback                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `20261224130000_page_offer.sql` | After quick capture and before the offer page. Check owner RLS, one default per rep and service-only access to save_page_contact. Existing entries remain private to the offer chooser until given a headline. | Restore the previous build first. Preserve any offer data before running the embedded rollback. |

## Pending follow-up · Autopilot

Apply `20261224100000_autopilot.sql` before setting `AUTOPILOT_ENABLED=true`. It adds five service-only tables (settings, mailbox connections, planned sends, do-not-contact, outcome events), their functions, and three triggers on `sessions`, `bookings` and `prospect_requests`. The triggers do nothing until a rep switches Autopilot on, so the old build is unaffected. Adding them briefly locks those tables; the file has `lock_timeout = '5s'` and a `BEGIN ROLLBACK` header. `AUTOPILOT_SECRET_KEY` must be set first (at least 32 characters, used for nothing else): changing it later signs every mailbox out and ends opt-out links already sent. To go back, unset `AUTOPILOT_ENABLED` and redeploy: nothing more is planned or sent, and opt-out links keep working while the key stays set. Keep the migration in place, because it holds people's opt-outs.

## Pending follow-up · First-time setup

Apply `20261224110000_onboarding.sql` before setting `ONBOARDING_ENABLED=true`. It adds the service-only `rep_setup` table and marks accounts present at migration time as finished. It stores setup progress, practice completion, and private website drafts. Website drafts use the chat model within the `playbookDraft` daily budget. Without a model, the reader uses the site’s own metadata. Practice opens from the final setup screen or Today and uses a static sample page and a template follow-up.

Join the prospect-page migration and `lib/domain/offer.ts` before enabling offers. The adapter expects nullable `headline` and `price` and a boolean `is_default` on `playbook_entries`, alongside `problem`, `checks`, and `resource_url`. Keep the partial unique index on the default per rep and the service-role-only `save_rep_offers` function, then regenerate database types. The prospect resolver uses the matching topic, falls back to the marked default, and renders the fields that are present.

## Pending follow-up · Lead capture and work email finder

The [PR #4 corrections](PR4-FIXES.md) revise pending migrations in place. Before rollout,
compare the migration history with the draft used by each environment. If an earlier
draft was applied, prepare a forward migration for that environment. Running the normal
migration command again will skip timestamps it has already recorded.

The capture build depends on `20261224140000_email_finder.sql` followed by
`20261224141000_capture_join.sql`. Keep both migrations in place if the app build rolls
back. Joined capture history and email consent stay attached to the surviving lead.

The finder defaults to off. Activation requires `EMAIL_FINDER_ENABLED=true` and
`ANYMAIL_FINDER_API_KEY` after legal review of the privacy notice, source disclosure and
the permitted use of found addresses.

Apply `20261224160000_lead_page.sql` after capture join and before enabling the build.
Smoke-test a saved lead's page, consent and removal, and verify that issuing a link
leaves stock unchanged. Follow the migration's rollback notes to preserve mailed links.

### Private setup drafts

After the offer migration, apply `20261224170000_setup_ai.sql` once before deploying the new welcome screen. Regenerate with `npm run db:types`. Test approval, failure rollback and account deletion in staging. Leave `SETUP_AGENT_ENABLED=false` until cross-family review and verification that every proxy, hosting log and analytics collector excludes `/api/setup-agent/*` including the path. Disable the switch first for rollback, revoke outstanding hashes, restore the previous app, then use the migration rollback notes if necessary. Dropping the columns loses pending agent drafts.

### HubSpot CRM

With CRM off, apply `20261224180000_hubspot.sql` once and regenerate database types.
Deploy with `CRM_ENABLED=false`. Arrange independent review of the OAuth flow,
data boundary and migration. Register the HTTPS redirect
`/api/crm/hubspot/callback` and the OAuth, contacts read and contacts write scopes
in the test HubSpot app. Verify connect, renew, backfill, note update, withdrawal
and disconnect with synthetic contacts on a real phone. Check that callback
query strings are excluded from proxy and hosting logs.

Set `CRM_SECRET_KEY` (at least 32 characters), `HUBSPOT_CLIENT_ID` and
`HUBSPOT_CLIENT_SECRET` before enabling CRM. `CRM_FAKE` is for local tests only.
Use the existing jobs cron to stage CRM work. Monitor queue lag and synthetic
429 and timeout recovery. If the outcome of a note create cannot be confirmed,
the worker looks for that note without issuing a second create.

For rollback, switch off CRM first. Revoke access in HubSpot before retiring
the app. The SQL rollback removes the local CRM records and job history.
Contacts and notes already sent stay in HubSpot. Changing the encryption key
requires reps to reconnect.

### Booking during capture

Apply `20261225080000_reconcile_capture_booking.sql` before deploying F17. It
updates the seven-argument booking writer. On a test lead, confirm that a Cal.com
webhook and a rep's booking mark count as one booking in either order. For
rollback, restore the previous app build and the writer named in the migration's
rollback notes. Keep the existing booking rows.

### Right moment

| Migration                     | When                                                            | Checks                                                                                                                                                                                              |
| ----------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261224190000_right_moment` | Apply once before deploying, with `RIGHT_MOMENT_ENABLED=false`. | Regenerate database types. Check the service-only functions, session erasure, appointment suppression and the rep-local email cap with synthetic leads. Review the privacy wording before enabling. |

For rollback, turn off `RIGHT_MOMENT_ENABLED` first. The worker finishes queued booking alerts quietly. Restore the previous app before using the SQL rollback notes. The rollback removes the return history, notification settings and booking alert history. Confirm bookings in the calendar before messaging when their completion cannot be verified through the Cal.com webhook.

### Teams and the manager's event report

| Migration                  | Order and checks                                                                                                                                                                                                                                                                                                                 | Rollback                                                                                                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `20261225090000_teams.sql` | After HubSpot, with `TEAMS_ENABLED` unset. Additive: eight service-only tables, their functions, and one trigger each on `sessions`, `autopilot_sends` and `auth.users`. `autopilot_claim_send` is wrapped, with the same signature. The triggers briefly lock those tables (`lock_timeout = '5s'`). No existing row is changed. | Unset `TEAMS_ENABLED` and redeploy. The embedded rollback then drops the teams, invites and shared links; leads and events are untouched. |

Regenerate types with `npm run db:types`. Two switches, both off by default: `TEAMS_ENABLED` for
the deployment, and one per team at `/ops/team`. Staff create a team there with its first manager,
who must already have a confirmed account. Everything else happens in Settings, Team.

Before turning it on: update the privacy notice for reps on a team, and check in staging that
proxy and hosting logs leave out `/join/*` and `/report/*`, because the address is the key. Then
try it with two made-up reps: invite, join, meet someone, read the report, open a shared link
signed out, turn it off, remove the rep.

The database cannot read `TEAMS_ENABLED`, so the jobs cron passes it on every minute, and staff
switching a team on passes it on at once. After switching it off, capture can go on being counted
for up to a minute; nothing shows it. If the cron is not running, nothing changes.

App access that comes only from a team ends with the membership or the team's switch. That person
can then sign out and email us, but cannot export or reach the deletion request in the app.

Rules the database keeps: only people certainly saved in a shared event after it was shared count,
unless the rep adds the others. A phone's own time is believed only when the server can confirm it; a removed rep loses the team at once and their unsent automatic messages
to its leads stop; the last manager cannot leave. The report counts live leads, so it shrinks when
leads are erased, deleted or reach the retention limit. A removed rep keeps, in their own account,
the leads they captured. Deleting that account removes those leads from the report too. Deleting the
account of a team's only manager leaves the team without one; staff then create a new team.

### Needs summary

| Migration                          | When                                                                            | Checks                                                                                                                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261225100000_needs_summary.sql` | Apply once before enabling `NEEDS_SUMMARY_ENABLED`. The switch defaults to off. | On synthetic leads, check source wording, stale plans, Save and Clear on two phones, owner isolation, erasure and retention. Confirm the prospect page, HubSpot and the team report exclude rep wording. |

For rollback switch off `NEEDS_SUMMARY_ENABLED` and restore the previous app.
Keep the nullable column to retain rep edits. The migration lists the SQL for
permanent removal, which also deletes the saved wording.
