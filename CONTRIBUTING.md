# Working on INSIGNAR

Use the issue or pull request to coordinate a change. A fresh checkout of
`Aasirwahab/NFC-final` and the shared task should give someone enough context to
start. No private vault, paid AI subscription or specific model is required.

## Before editing

1. Agree on a user outcome and one failure case. Confirm new product scope
   with Zaid. Check recent commits, open PRs and unshared work with Aasir.
   An empty PR list cannot reveal local edits on another machine.
2. Record one writer, affected files, dependencies and the base commit on the
   issue. For sensitive work, keep details in an approved private channel.
3. Inspect your checkout. Confirm the remote belongs to this repository before
   fetching. Keep any existing work intact.

```bash
git status --short --branch
git worktree list
git fetch origin
git rev-parse origin/main
git log -5 --oneline origin/main
```

Start from verified remote main in a separate worktree. Substitute a unique
branch name and an unused sibling directory in this example.

```bash
git worktree add -b codex/example-change ../insignar-example origin/main
cd ../insignar-example
```

Never commit directly to main. Keep one writer per file and one implementation
branch per task. Coordinate overlapping edits with Aasir first. Limit active
implementation worktrees to three. Finish existing work before starting new
features if more than three PRs are open. When taking over a change, resume
the same branch after accounting for local work.

## Set up and verify

Use Node 24 and the committed npm lockfile. Run `npm ci` in the new worktree.
Use the tracked configuration example as a checklist. Obtain development-only
values privately. Never overwrite existing local settings. Confirm the target
of each linked service before use. Work with synthetic data and isolated
services. Start the app with `npm run dev`.

Start with the smallest test that demonstrates the problem. Before review run
the following checks in the isolated worktree. Investigate any failure.

```bash
npm run typecheck
npm run lint
npm run format:check
npm test
npm run db:types
git diff --exit-code -- lib/db/types.ts
npm run build
git status --short
```

Type generation rewrites the local types file using the in-process database.
For an intended schema change, review and include generated types with the
migration. Then rerun the consistency check on the resulting commit.
The build includes environment, client bundle and prospect size checks.
Report missing checks. A successful deployment status alone cannot establish
that tests passed.

## Verify the affected journey

| Area                 | Evidence to include                                                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture and editing  | Save, reopen, interrupted photo, failed scan, retry and protection of newer drafts.                                                                                    |
| Prospect page        | Right owner and recipient, signed-out access, delayed AI, contact or booking, back and reopen.                                                                         |
| Follow-up and export | Correct fields and recipient, editable draft, manual handoff and no unintended send.                                                                                   |
| UI                   | Production build at 320 and 390 px and desktop with LinkedIn blocked. Check keyboard, zoom, empty, loading, failure and recovery. Verify on a real phone before merge. |
| Database             | Migration, generated types, service-only grants, ownership isolation, staged checks, drift comparison and a recovery plan.                                             |

Use the relevant rows. Put schema changes in `supabase/migrations/`. Never
apply SQL manually through a dashboard. Local tests cannot verify hosted
configuration. Confirm the target and obtain approval before remote changes.

## Review and release

- Aasir coordinates engineering review. Request independent review of the diff
  and evidence. For AI-assisted work, use a fresh reviewer from another model
  family. A builder cannot sign off their own implementation.
- Record base, head, tested and reviewed commits. Rerun affected checks after
  changes. Limit full review to two rounds, then recheck specific corrections.
  Escalate unresolved risks.
- For releases retain separate engineering and user-experience assessments
  from independent reviewers in different model families. Verify expected
  behavior, completeness and the accuracy of user-facing claims.
- Zaid authorizes each push, merge, migration, settings change and deployment
  separately. A preview decision does not authorize release. Check deployment
  automation before publishing or merging. Record the deployed commit,
  smoke checks and rollback target separately.

## Hand off in one comment

> Outcome and remaining issue · writer and next person · branch and head ·
> local-only files or dependencies · checks at the tested commit · review and
> approval still needed · rollback.

Keep credentials, customer records, private notes, strategy and pricing out
of this public repository, issues, screenshots and logs. Use sanitized
examples. Never send private lead notes to an AI service.
