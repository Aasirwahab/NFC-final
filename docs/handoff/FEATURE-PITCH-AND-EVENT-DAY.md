# Branch `feature/pitch-and-event-day` — read this first (for Aasir)

**Status: NOT live. Do not merge to `main` or deploy until Zaid says yes.**
`main` in this repo is the exact live app (old repo commit `730618f2`). This branch is `main` plus 9 commits, all tested locally only.

## What this branch adds, in plain words

| Area                                  | What changes                                                                                                                                                                                                                                                                 | Switch (env var)              | Default |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------- |
| **Pitch generation** (`lib/enrich/*`) | A "sweet spot" step picks the one thing the lead cares about from the rep's own note, then writes a short pitch using only facts we can check (the rep's note, the lead's typed details, a LinkedIn profile, the company website). An evidence check rejects invented facts. | `PITCH_SWEET_SPOT_ENABLED`    | **off** |
| **Web search for the company site**   | If the lead has no website, we search and show up to 3 candidates as "Is this them?". The rep picks one. Nothing is used automatically.                                                                                                                                      | `RESEARCH_WEB_SEARCH_ENABLED` | **off** |
| **Event-day fixes**                   | Six small fixes: clearer research status text, a working website-check link, Today opens on the right tab, services fallback, chat context, alerts wording, invite warning.                                                                                                  | none                          | on      |
| **Own form inline**                   | The rep's own question form shows on the prospect page, not two taps deep.                                                                                                                                                                                                   | none                          | on      |
| **Chat fix**                          | The prospect-page assistant says it is an AI and never says "we met". If an event is set it only suggests asking the rep.                                                                                                                                                    | none                          | on      |

## Pitch design rules (so it does not sound generic)

- Keep the angle from the rep's note; name the rep's real offer.
- Quote titles exactly as found (e.g. "Co-Founder & CTO"); never guess or round up.
- One easy ask at the end. No promised bookings, no "I researched you".
- If we are not sure which person/company it is, say so or pitch from the note only.
- If the evidence check rejects a draft, fall back to the plain template (the old behaviour).

## Where to look

- Pitch: `lib/enrich/pipeline.ts`, `plan.ts`, `gate.ts`, `prompts.ts`, `review-evidence.ts`
- Web search + pick: `lib/enrich/research.ts`, `app/(app)/sessions/[id]/edit/research-card.tsx`
- Tests: `tests/unit/sweet-spot.test.ts`, `web-research.test.ts`, `research-card-actions.test.tsx`

## Verified (local, before this repo split)

Full test suite 2,703 passed, typecheck clean, lint 0 errors, prettier clean.

## NOT done / needs a decision

- **No database migration is included.** Saving a card lead with no topic still fails in the database function `save_session_details` (needs a migration; Zaid decides).
- LinkedIn candidate picking (when no LinkedIn link) is **not built**; it needs a database change to be safe.
- Pitch quality with a real model on the final build is still being measured. Keep both switches off until Zaid has read real pitches.
- Old repo with all history and branches: `Aasirwahab/NFC-card`.
