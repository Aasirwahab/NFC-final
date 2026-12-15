# INSIGNAR demo tools

Run from the repository root with Node 24. Export `DEMO_USER_ID` with your rep profile UUID and load `SUPABASE_SERVICE_ROLE_KEY` for the target project into your current shell.

## Local

Use a separate local Supabase project with the release migrations and your demo rep profile. For PGlite-only verification, run `npx vitest run tests/integration/demo-seed.test.ts`.

```sh
export SUPABASE_URL=http://127.0.0.1:54321
node scripts/demo/seed-demo.mjs --user-id "$DEMO_USER_ID"
node scripts/demo/seed-demo.mjs --user-id "$DEMO_USER_ID" --yes
node scripts/demo/seed-demo.mjs --user-id "$DEMO_USER_ID" --remove --yes
```

Run removal after recording and rehearsing. The seed can be reapplied and keeps existing demo rows as they are.

## Production

Set `SUPABASE_URL` to the production Supabase origin in your shell. Review the dry run and give your explicit go before running the command with `--yes`.

```sh
node scripts/demo/seed-demo.mjs --user-id "$DEMO_USER_ID" --production --confirm-user-id "$DEMO_USER_ID"
node scripts/demo/seed-demo.mjs --user-id "$DEMO_USER_ID" --production --confirm-user-id "$DEMO_USER_ID" --yes
node scripts/demo/seed-demo.mjs --user-id "$DEMO_USER_ID" --production --confirm-user-id "$DEMO_USER_ID" --remove --yes
```

## Record

Use an existing Playwright installation with Chromium and set `APP_URL` to the app origin. The app needs `PERSON_ENRICH_ENABLED=true`, a configured `APIFY_TOKEN`, and `PLAN_PITCH_ENABLED=true` to show both sections.

```sh
npx --no-install playwright codegen --save-storage=/tmp/insignar-demo-state.json "$APP_URL"
node scripts/demo/record-demo.mjs --base "$APP_URL" --state /tmp/insignar-demo-state.json --out /tmp/insignar-demo.webm
```

Sign in manually in the codegen window and close it once Today loads. Keep the storage-state file private. The recorder uses the actual prospect view inside the rep preview tab.
