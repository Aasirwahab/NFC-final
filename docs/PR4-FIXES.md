# PR #4 verification notes

These checks correspond to the [review of 9040328](https://github.com/Aasirwahab/NFC-final/pull/4#pullrequestreview-6508191918).
Run `npm ci`, `npm run db:types`, `npm test`, `npm run typecheck`, `npm run lint`,
`npm run format:check` and `npm run build` with the CI configuration. Check for
unexpected changes to `lib/db/types.ts` after regeneration.

## Hosted CI

Look for a successful CI run on the current commit before merging. If GitHub
does not schedule a push or pull request run, dispatch the workflow against the
fix branch and verify the run's commit SHA.

```sh
gh workflow run ci.yml --ref codex/pr4-fixes
gh run list --workflow ci.yml --branch codex/pr4-fixes
```

The hosted runner starts a disposable Supabase stack, applies migrations, creates
a synthetic account and seeds demo cards. It checks the database and queue via
`/api/health` and confirms that `/c/DEMXDUNE` renders the seeded business profile.
The failed demo card intentionally creates a dead job. Hosted staging still needs
separate checks for provider configuration, phone behavior and production-like data.

## What to verify

1. Edit a queued capture while its join is syncing. Keep the newer edit for review against the surviving lead.
2. Choose a non-default event, then capture a second person. Both people stay in that event through a reconnect.
3. Deliver a past meeting after a new undated manual booking. Keep both records.
4. Submit a digital request without a physical card. Check the inbox and reject a stale handoff.
5. Exclude a message from a batch, then refresh. It stays excluded.
6. Check that a matching substring or email plus tag alone cannot qualify a callback address.
7. Enter a booking address. Leave the follow-up permission marker unset.
8. Request an offer copy, then edit only the phone. Keep the follow-up hold.
9. Try joining a lead with an edited private summary. Preserve the source when the join would lose those edits.
10. Exercise email suggestions against PostgREST with both card relationships present.
11. Interrupt the last send attempt. After ten minutes the enabled cron sweep marks the result uncertain without sending again.
12. Replay a booking creation after cancellation or rescheduling. Keep the terminal status.
13. Save contact details without topics. Check that a pending physical card still requires the handoff checks.
14. Join three meetings with different topics. The first CRM note retains the original topics.
15. Open a draft twice and save a change in one tab. Reject a stale save from the other tab.
16. Seed over 500 holds and an older scheduled send. Upcoming still includes the send.
17. Rotate a mailbox token while a previous refresh is in flight. A late rejection leaves the new connection intact.
18. Trigger mixed results in Send all now. Count every skipped item.
19. Scan a short LinkedIn QR code. Show instructions to retake or enter the full profile.
20. Compare preview with the public page for a known contact. Both omit the redundant prompt.
21. Put synthetic forbidden values in each offline asset type in a test fixture. The bundle check must fail.

## Release checks

The SQL edits assume the December 22–25 files changed here are pending. Test the
full chain on a disposable database. If any draft ran previously, reconcile its
function definitions, grants, indexes and joined capture history before rollout.
The new snapshot cannot reconstruct earlier topics already combined by a previous
build. Review existing booking permission markers separately before enabling sends.

PGlite covers database behavior locally. Use synthetic records in staging to check
PostgREST relationship selection, phone storage and camera behavior, calendar
delivery, mailbox rotation and HubSpot note updates before enabling those features.
