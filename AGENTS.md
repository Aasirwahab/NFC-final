# INSIGNAR contributor instructions

Read [CONTRIBUTING.md](CONTRIBUTING.md) before editing. Use the shared issue or PR
for current scope. Check remote main, local changes, active branches and overlap.
One writer per file. No direct main commits. Keep unrelated changes intact.

Use Node 24. Run the relevant tests and the documented review checks. Report the
exact commit, skipped checks and remaining risks. Keep real data, private notes and
secrets out of code, logs and model inputs. Use test services. Preserve independent
review and real phone checks. Aasir coordinates engineering review. Each push,
merge, migration, settings change or deployment needs Zaid’s explicit authorization.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
