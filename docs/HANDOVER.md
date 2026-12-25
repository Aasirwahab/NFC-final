# Taking over INSIGNAR

Written 25 December 2026 for `zaid/release-3`. Start here, then [CONTRIBUTING.md](../CONTRIBUTING.md).
Nothing on this branch is deployed. `main` is what runs in production.

## What this branch adds

| Area                           | What a rep or visitor gets                                                                                | Switch                                        | Main code                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------- |
| Capture                        | Live camera for cards, badges and QR codes. Save a LinkedIn QR with no name. Adding people with no signal | none                                          | `app/(app)/sessions`, `lib/capture`, `lib/offline`          |
| Search                         | Several sources, visible "Search is down" message, optional people search                                 | `PEOPLE_SEARCH_ENABLED` (extra source only)   | `lib/search`, `lib/lookup`                                  |
| Prospect page                  | Offer, price, example, one contact box, greeting by time                                                  | none                                          | `app/c/[code]`, `lib/landing`                               |
| Book it now                    | Pick a time together straight after saving                                                                | none (needs the rep's Cal.com link)           | `lib/booking`, `app/(app)/sessions`                         |
| Onboarding                     | One box, a drafted card, "Is this right?", connect email, practice person                                 | `ONBOARDING_ENABLED`                          | `app/(app)/welcome`                                         |
| Setup by the rep's own AI      | A 30-minute private link that can only fill setup drafts                                                  | `SETUP_AGENT_ENABLED`                         | `lib/mcp`, `app/api/setup-agent`                            |
| Autopilot                      | Follow-up sent from the rep's own Gmail or Outlook. First three need approval                             | `AUTOPILOT_ENABLED`                           | `lib/autopilot`, `lib/mailbox`                              |
| Right moment                   | One capped email to the rep when booking was opened and not finished                                      | `RIGHT_MOMENT_ENABLED`                        | `lib/landing`, `lib/notify`                                 |
| Needs summary                  | What they asked for, likely worry, what to ask next, with sources                                         | `NEEDS_SUMMARY_ENABLED`                       | `lib/rep`                                                   |
| Teams                          | Invites, manager view, event report and a shareable copy                                                  | `TEAMS_ENABLED`, then per team at `/ops/team` | `app/(app)/settings/team`, `app/(app)/events`, `app/report` |
| HubSpot                        | One-tap connection, contacts and one note each                                                            | `CRM_ENABLED`                                 | `lib/crm`, `app/api/crm`                                    |
| Email finder                   | Looks up a missing work email in the background                                                           | `EMAIL_FINDER_ENABLED`                        | `lib/enrich/email`                                          |
| Short pitch and writing styles | Shorter note in the rep's chosen style                                                                    | `PITCH_V14_ENABLED`                           | `lib/enrich`                                                |
| Voice recap                    | Speech to text on the server                                                                              | `MODEL_SPEECH`                                | `lib/capture/speech.ts`                                     |

Every switch is off by default. With all of them off, the capture, search, prospect page and
screen changes in the first four rows still ship. Those need review first.

## Run it locally

1. Node 24. `npm ci`.
2. `npm test` needs no Docker, no keys and no cloud project.
3. For the app itself: Docker running, then `npx supabase start`. Confirm it is the local stack.
4. Copy `.env.example` to `.env.local`. Use the local addresses and keys that the previous
   command prints. Never point a local copy at the production project.
5. Safe local settings: `MODEL_PITCH=mock`, `MODEL_CHAT=mock`, `SEARCH_PROVIDER=mock`,
   `AUTOPILOT_FAKE_MAILBOX=true`, `CRM_FAKE=true`. Switches need their secret as well:
   `AUTOPILOT_SECRET_KEY` and `CRM_SECRET_KEY`, 32 or more random characters.
6. `npm run dev`. New accounts wait for approval at `/ops`, which opens for `STAFF_EMAILS`.

Follow-ups, lookups and alerts run as jobs. Nothing calls the cron locally, so call
`/api/cron/jobs` with the `CRON_SECRET` bearer token when a job should run.

## Database

17 migrations are new compared with `main`, `20261222090000` to `20261225100000`. Apply them in
timestamp order. [RELEASE-v0.4.0.md](RELEASE-v0.4.0.md) has the checks and rollback for each one.
Two from 18 December (`guard_card_return`, `profile_retry`) are already on `main`. Check whether
production has them: `npx supabase migration list` against the confirmed target is the evidence.

## Before production

1. Replace the Apify token. Confirm the live search key and its backup.
2. Protect `main` and make the GitHub checks required.
3. Create a separate Supabase project for testing. Previews must not use the production one.
   `vercel.json` turns previews off for this branch until then.
4. Review, then apply the migrations to the test project and walk the whole journey on a real
   iPhone: card, badge and LinkedIn QR, no signal, a real mailbox and a real Cal.com booking.
5. Rehearse going back. Then migrations first, app second, switches last and one at a time.

Accounts still to create: a Google and a Microsoft app for sending email, a HubSpot developer
app, and a verified Resend domain.

## Not proven

- Real iPhone, real mailbox, a completed Cal.com booking, a real HubSpot account.
- Live AI quality for the new pitch, speech and needs summary.
- Replies and bounces are not read from the mailbox. The rep marks them.
- The privacy page needs a legal check before page-open alerts or the email finder are used.
- There is no browser test in GitHub yet. Run the main path by hand after each screen change.

## How to review it

The difference from `main` is large, so read it by risk rather than by file:

1. `supabase/migrations`: grants, row security, erasure.
2. `lib/autopilot` and `lib/mailbox`: anything that can send a message.
3. `app/c/[code]` and `app/api/landing`: anything a signed-out visitor can reach.
4. `lib/mcp`, `app/api/setup-agent`, `app/join`, `app/report`, `lib/crm`: private links and tokens.
5. `lib/offline` and `lib/capture`: lost, doubled or mixed-up people.
6. Screens.

## Branches

| Branch           | Use                                                           |
| ---------------- | ------------------------------------------------------------- |
| `main`           | Production                                                    |
| `zaid/release-3` | Everything above. Start new work from here until it is merged |

Unfinished side work is not on GitHub: a LinkedIn-to-email flow, some event-capture wording, and
two unsaved experiments. None is needed for this release. Ask Zaid before rebuilding them.
