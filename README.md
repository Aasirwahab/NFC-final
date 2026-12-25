# INSIGNAR

INSIGNAR helps a rep turn a conversation into a personalized follow-up page.
A prospect can open the page from a card or link and take the next step.

**Taking over, or new here? Read [docs/HANDOVER.md](docs/HANDOVER.md) first.** It says what is built,
what is switched off and what is not proven.

**Start with [CONTRIBUTING.md](CONTRIBUTING.md)** for setup, work ownership,
verification, handoff and release approvals. AI assistants should also read
[AGENTS.md](AGENTS.md). Use the current PR, commit and deployment evidence for
release status. Dated milestones below describe earlier development.

Section references throughout this codebase (`§16`, `§22.4`) point into the
project's build specification, and every decision that shaped the code is quoted
inline next to the code it explains, so the source is readable on its own.

---

## What changed on 2026-09-30

A large beta upgrade sits on stacked branches (PRs #5 to #9, on top of #1 and #2). In short: cards are now **issued to a rep** and the **first tap registers** the lead; reps add details by **saying one line or photographing the prospect's card**; the AI note is **calmer and checked harder**, the rep's **private note never reaches a model**, model calls ask for **zero data retention**, and a rep-written **playbook** gives the prospect something useful. The full map, migration order, new environment variables, review checklist and the real-phone test are in [`docs/handoff/2026-09-30-beta-upgrade-for-aasir.md`](docs/handoff/2026-09-30-beta-upgrade-for-aasir.md). Offline capture (Phase 6) is no longer required for the pilot under the new card model.

---

## Historical phase tracker

| Phase | What                                                                                                             | State                         |
| ----- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| 0     | Foundations — repo, env schema, CI gates, auth                                                                   | **Done**                      |
| 1     | Cards and sessions — schema, RLS, `register_card`, `/c/[code]`, capture                                          | **Done**                      |
| 2     | The landing page, all four states                                                                                | **Done**                      |
| 3     | The queue — `claim_jobs`, worker routes, cron, reaper                                                            | **Done**                      |
| 4     | The pipeline — steps 1–7, `safeFetch`, quality gate                                                              | **Done\***                    |
| 5     | Chat, booking, email — plus rep tap alert, save-the-rep's-contact, pitch preview and rating                      | **Built†**                    |
| 4b    | Rep capture polish — card scan, lookups, link paste, compact pickers, prospect page "Quiet Note" (2026-10-30/31) | **Live** (main `1635ffe`)     |
| 5b    | Field pilot — 20 cards at one real event, before Phase 6                                                         | Not started                   |
| 6     | Offline hardening — service worker, outbox, sync badge                                                           | Not started                   |
| 7     | Follow-up and export — plus results for each event                                                               | Built, pending review/staging |
| 8     | Physical production and live test — plus a QR code on every card                                                 | Not started                   |
| 9     | _After v1:_ faster capture — business-card photo, voice note                                                     | Not started                   |
| 10    | _After v1:_ team accounts and CRM connectors                                                                     | Not started                   |

\* Phase 4 runs end to end against an offline **mock** model in tests. **Since
2026-10-29 production runs a real model** (OpenRouter) and the pitch pipeline
works live: see [docs/PRODUCTION.md](docs/PRODUCTION.md) for the live setup and
what is still open. Without `MODEL_PITCH` and `MODEL_API_KEY`, production does
not run the pipeline on the mock: prospects get the designed template pitch.

† Phase 5 is built and tested against the in-process database, with email and
chat running on their offline fallbacks. What the tests prove: the sixth chat
request is refused even when six are fired at once; a replayed booking webhook
does not duplicate; a first view queues exactly one tap alert; a rep's preview
records no view and a re-enrich leaves a rep-edited pitch untouched. What still
needs the real accounts and real phones before Phase 5 is done:

- a test email landing in a Gmail inbox, not spam (Resend + SPF/DKIM/DMARC);
- a real Cal.com booking arriving through the webhook, linked to its session;
- the vCard opening "Add contact" on an iPhone and on an Android phone;
- the new migrations pushed to the Supabase project (`npx supabase db push`).

---

## Landing page

The front door (`/`) is the INSIGNAR landing page, served from `/insignar` (the old `/legacy` page was removed 2026-12-04). See [docs/INSIGNAR_LANDING.md](docs/INSIGNAR_LANDING.md).

## Getting started

Use Node 24 and the lockfile procedure in [CONTRIBUTING.md](CONTRIBUTING.md).
Skip the example copy step if local configuration already exists.

```bash
npm ci
cp .env.example .env.local
```

Fill in `.env.local`. Generate the two bearer secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Then:

```bash
npm run dev
```

### The database workflow

Every schema change is a file in `supabase/migrations/`, applied with the CLI.
**Never paste SQL into the dashboard's SQL editor**, in any environment (§11) —
it applies the change but records nothing, so the next `db push` tries to
re-apply it and fails, and the environments quietly drift apart.

The CLI is a pinned dev dependency. The following is an operator reference.
**Do not run this block during onboarding.** Confirm an isolated target, review
migration drift and grants, and obtain explicit approval for each remote action.

```bash
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase migration new <descriptive_name>   # then write the SQL
npm test                                        # the harness applies it too
npx supabase db push --dry-run                  # see what will run
npx supabase db push
npm run db:types                                # regenerate lib/db/types.ts
```

After a push, check the project's security advisor (Dashboard → Advisors, or
the Supabase MCP `get_advisors`). It is what caught the function-grant bug
fixed in `20260921105702_lock_down_function_execute.sql`.

Enable point-in-time recovery on day one (§24.4) — `cards` and `sessions` cannot
be reconstructed by any means.

---

## Commands

| Command                | Does                                                  |
| ---------------------- | ----------------------------------------------------- |
| `npm run dev`          | Development server                                    |
| `npm run build`        | Runs the env gate, builds, then the secret-leak gate  |
| `npm test`             | Unit and integration suites                           |
| `npm run typecheck`    | `tsc --noEmit`                                        |
| `npm run lint`         | ESLint, including the raw-`fetch` gate                |
| `npm run db:types`     | Regenerate `lib/db/types.ts` from the migrations      |
| `npm run check:env`    | The env schema gate on its own                        |
| `npm run check:bundle` | The secret-leak gate on its own (needs a build first) |

### Testing without Docker

The integration suite applies the real migrations to an in-process PostgreSQL
([PGlite](https://pglite.dev)) and exercises the RPCs against it, so
`npm test` needs no Docker, no Supabase CLI and no cloud project. The same
harness generates `lib/db/types.ts`.

This covers the invariants §9.5 says the schema must enforce — including the
partial unique index that makes the v1 data leak impossible — but it has no
GoTrue and no PostgREST, so the `auth` schema, the Supabase roles and Supabase's
default privileges are shimmed in `tests/integration/harness.ts`.

The shim must never be stricter than production. The first version omitted
Supabase's default grants, so a migration that left every RPC callable by `anon`
passed here and failed on the live project. It is not a substitute for checking
the real project's advisors after a push.

---

## The four CI gates (§25.2)

The workflow defines verification on pull requests and pushes to main.
Confirm the actual run and conclusion for the commit under review. The fourth
gate is pending and requires separate release evidence.

1. **typecheck · lint · unit** — plus a check that `lib/db/types.ts` is in sync
   with the migrations.
2. **Secret-leak check** — scans every browser-visible file (client chunks _and_
   prerendered HTML) for the service-role key by name and by value. Backed by
   `import 'server-only'` in `lib/db/service.ts`, which makes a client-side
   import a build error.
3. **Raw-fetch check** — ESLint bans `fetch` outside `lib/http`, which is the
   SSRF guard's single entry point (§22.4).
4. **migrate · smoke** — not wired yet: it needs Supabase credentials as
   repository secrets. The comment in `.github/workflows/ci.yml` lists them and
   the exact steps.

The env schema gate runs as `prebuild`, so a missing secret fails the **build**
rather than a request at nine o'clock during an event.

---

## Demo cards

After running the seed, these four codes produce the four render states of §16:

| URL           | State       | What the prospect sees               |
| ------------- | ----------- | ------------------------------------ |
| `/c/DEMXDUNE` | `completed` | The researched pitch                 |
| `/c/DEMXWRKG` | `crafting`  | "Putting something together for you" |
| `/c/DEMXFA23` | `failed`    | The deterministic template pitch     |
| `/c/DEMXPEND` | `pending`   | The warm generic page                |

Open them signed out to see the prospect view, and signed in as the owner to see
the rep view. A rep self-tap deliberately does **not** set `first_viewed_at`.

---

## Decisions taken while building

Points where the spec left a choice open, or where this deviates:

- **No `shadcn/ui` CLI.** The spec lists it for "components you own in-repo".
  The four primitives this needs (`button`, `input`, `textarea`, `field`) are
  hand-written in `components/ui/` instead, which is the same benefit without
  pulling ~15 Radix packages into a page with a two-second LCP budget. Worth
  revisiting when a combobox or a date picker is needed.
- **No browser-side Supabase client at all.** The spec allows the anon key for
  rep auth. Auth runs server-side through `proxy.ts` and Server Actions instead,
  so nothing in the browser ever holds a Supabase client. Slightly tighter than
  §9.2 requires.
- **Types are generated from the migrations**, by `scripts/gen-types.ts`, rather
  than by `supabase gen types`. Same output shape, no CLI or cloud project
  needed. Swap to the official generator whenever it becomes convenient — CI
  checks the file is in sync either way.
- **`lib/http/client.ts` exists** so that the raw-`fetch` ban has no exceptions.
  Same-origin only; it is not `safeFetch` and carries none of its guards.
- **Phase 4/5 secrets are optional in the env schema.** `MODEL_API_KEY`,
  `RESEND_API_KEY` and `CAL_WEBHOOK_SECRET` are marked optional so the app boots
  without them today. Make each one required as its phase lands.
- **No dark mode.** The prospect page is handed to a stranger's phone and has one
  shot at looking deliberate; a second theme is a second thing to get wrong.
- **A fifth `/c/[code]` state: `unavailable`.** Not in the spec. §16 gives four
  render states and a generic 404, but folding "database unreachable" into that
  404 tells someone holding a perfectly good card that it is not active — and
  they throw it away. A query error now renders "Your card is fine — this is on
  us" instead. Still no raw error, and the enumeration guarantee in §22.2 is
  untouched: this state is reachable only by an infrastructure failure, never by
  guessing a code.
- **Each worker claims its own job; the kick claims nothing.** §13 has the kick
  claim N jobs and fan out one HTTP call per claimed job. If one of those calls is
  dropped, its job sits `running` with no worker until the reaper frees it ten
  minutes later — and a prospect tapping in that window gets the template.
  Here `/api/jobs/run` claims for itself, so a dropped call costs one worker and
  the job stays `queued` for the next sweep. Same exactly-once guarantee.
- **`claim_jobs` takes an optional type filter**, so a deployment only claims job
  types it has a handler for. A type from a later phase — or from a newer deploy
  mid-rollout — waits untouched instead of being failed and dead-lettered.
- **Running out of time gives the attempt back.** `yield_job` re-queues without
  counting the attempt; a crash (reaped) does count, so a job that reliably kills
  its worker eventually dies.
- **The worker URL comes from `NEXT_PUBLIC_APP_URL`, never the request.** The kick
  sends `WORKER_SECRET` to it; deriving it from the `Host` header would hand the
  secret to whoever controls that header.
- **AI SDK v7, not the v5-era APIs the spec names.** Structured output is
  `generateText` with `output: Output.object(...)` — the spec's `generateObject`
  — and the system prompt is `instructions`, not `system`.
- **Models through the Vercel AI Gateway**, with model ids as configuration
  (`anthropic/claude-opus-5`). One key, and changing provider is an env change —
  §14.3's "one-line change", literally. The gateway joins the §23 sub-processor
  list alongside whichever provider it routes to.
- **Every research fact must quote the page verbatim**, and facts whose quote is
  not on the page are dropped. That stops the model inventing things about the
  prospect's company, and it bounds prompt injection (§22.5): planted text can at
  worst become a "fact" the page itself states — never a claim it does not make.
- **No web search in step 3.** Research reads the company's own homepage and
  about page. A web-search tool is provider-specific, so it belongs with the
  provider decision. The pipeline has a step for it; nothing else changes.
- **A domain is only used with evidence**: the prospect's work-email domain, or a
  guessed domain whose own homepage names the whole company. Researching the
  wrong company is worse than researching none, so an unverified guess is dropped.
- **The gate judges what the prospect reads** — the page's "Hi Tom," plus the body.
  It is tuned to reject: a false rejection costs a retry and, at worst, the good
  template; a false pass puts an invented price or a quoted note in front of a
  prospect. It deliberately allows the word "AI" (TMA sells AI) and "your site"
  (construction language), and its names list leaves out names that are also
  words (Will, Mark, Grace).
- **The stale-edit race from Phase 3 is fixed** with a details revision: the
  commit refuses a stale one and the job restarts against the new details.
- **No `revalidateTag` at commit** (§14 step 7). `/c/[code]` is rendered per
  request and never cached, so there is nothing to invalidate.
- **The rep's pitch edit is its own column** (`rep_pitch`), not an overwrite of
  `generated_pitch`. A re-enrich can never replace the rep's words, and ratings
  keep judging what the model wrote. Ratings are a table, one row per pitch
  text, so a regenerated pitch keeps the old ratings for prompt tuning.
- **The chatbot never sees the private note.** §18.2 allows it "to set tone";
  a chatbot needs no tone hints, and a note that is not there cannot leak.
  Replies pass the pitch gate's claim checks (`claimFailures`), and a reply
  that fails is replaced with an honest hand-off to the rep.
- **No booking confirmation email from us.** §19.1 says to send one if an email
  is known; Cal.com already confirms to both sides, and a second copy reads as a
  mistake.
- **Booking uses Cal.com's embed, not a link.** Metadata passed through the
  embed config is documented to reach the webhook; through a plain URL it is
  not. The session id travels as `metadata[session_id]`.
- **"Email me this page" saves the address only when the rep has none**, and
  the form says the rep will see it. Limited to 3 an hour per IP and 3 a day
  per card, since a card is a bearer token.
- **Tap alerts go to the rep's sign-in email; the vCard uses a separate
  `contact_email`** the rep chooses in Setup — the sign-in address is not
  theirs to publish by default.
- **The owner never spends the prospect's features.** Chat, booking and email
  capture refuse the card's owner, signed in or recognised by the rep-device
  cookie, and are switched off in the rep's preview.

## Historical decision list · reconfirm before acting

These are flagged in the code with `TODO(zaid)` and in §28 of the spec:

- **`/privacy` placeholders** — registered company name and a monitored contact
  address. The wording should be checked by someone qualified before the product
  is sold (§23).
- **Retention period** — 12 months from last activity is written on the privacy
  page as the spec's defensible default. The Phase 7 purge is implemented but
  remains unapproved for deployment; its duration must match the final policy.
- **Model provider** (§28) — the one thing standing between Phase 4 and a real
  pitch, and it decides whether §23.2 needs a transfer risk assessment. Once
  chosen: create an AI Gateway key, then set `MODEL_API_KEY`, `MODEL_PITCH` (the
  best model — the pitch is the product) and `MODEL_CHAT`. The build refuses a
  real model id without a key.
- **Resend and Cal.com accounts**, plus the domain. Supabase and Upstash exist.
  Then set `RESEND_API_KEY`, `EMAIL_FROM` and `CAL_WEBHOOK_SECRET`, point a
  Cal.com webhook at `/api/webhooks/cal`, and add each rep's Cal.com link and
  contact email in Setup.
- **Vercel plan (done: Pro).** The team is on Pro, so the every-minute cron works. If `NEXT_PUBLIC_APP_URL` points anywhere the server cannot reach, the cron logs `post_to_self_failed` and jobs stay queued (seen 2026-10-29). The note below applies only to Hobby.
- **Vercel Pro, or a slower sweep.** `vercel.json` schedules `/api/cron/jobs`
  every minute, as §13 specifies. Vercel's Hobby plan only allows daily cron jobs
  and rejects the deploy. To run on Hobby, change the schedule in `vercel.json`
  to daily first: the `after()` kick still runs every job, and the cron is only
  the safety net for a missed kick and the reaper for a crashed worker — so a
  daily sweep means a missed job can wait up to a day.

## Historical gaps · verify against current code

- **Pitch quality is unproven until a real model runs.** The prompts are written
  to the spec and the gate enforces its rules, but the prompt will need tuning
  against real output — budget time for it once the provider is chosen.
- **The gate's claims check is patterns, not understanding.** It catches prices,
  percentages and credentials that the brief does not contain. It cannot catch an
  invented capability stated plainly ("we integrate with SAP").
- **The mock's pitches read as assembled, because they are.** They exist to prove
  the plumbing locally; production never shows them to a prospect.
- **SKIP LOCKED under real parallel load** is not exercised by the test suite: the
  in-process Postgres is single-connection, so concurrent workers interleave
  rather than contend. The suite proves no job is handed out twice or lost; the
  lock contention itself needs the real database.
- Without a Resend key, Cal.com link or real chat model, the matching feature
  hides itself or falls back: the tap alert is logged and skipped, booking and
  "email me" do not render, chat answers from the offline mock. A dead button on
  the one page that gets one chance would be worse than no button.
- Profile photos are an arbitrary URL, not an upload. §22.6's Supabase Storage
  rules apply when that changes.
- **`.env.local` has a `NEXT_PUBLIC_SUPABASE_SECRET_KEY`.** Nothing reads it, so
  nothing leaks today, but the `NEXT_PUBLIC_` prefix puts it into browser code the
  moment anything does. Rename or delete it.

## Operator console

Staff-only card issuing, sticker writing and stock: see [docs/OPS_CONSOLE.md](docs/OPS_CONSOLE.md).
