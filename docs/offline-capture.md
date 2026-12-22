# R5a Capture handoff

## Capture screen

- While online, bootstrap the owner from the verified app account. Remember only its ID
  for an offline launch. Clear that binding and the rendered form on sign-out or account
  switch. Open offline only after this phone has opened Capture online while signed in.
- Mount `startOfflineSync({ onSignInRequired, onSettled: refresh, onError })` from
  `@/lib/offline/browser` in the app shell. Call `runner.stop()` on unmount or account switch.
  The runner wakes on start, a local save, reconnect, visibility and its timer.
- Import `offlineStore` from `@/lib/offline/store`. Set `id = crypto.randomUUID()` and
  `captured_at = new Date().toISOString()` once when starting a person. Keep both on edit.
- Await `offlineStore.putDraft({ owner, id, captured_at, fields, photos, revision })`.
  Omit `revision` for a new draft. On edits pass the revision returned by the store.
  Provide the complete form as `fields` using the details PATCH keys, and keep photos as
  `{ purpose, blob }` entries. Clear the form only after the promise resolves.
- Refresh with `listMine(owner)`, `get(owner, id)`, `countWaiting(owner)` and
  `storageStatus(owner)` on that store. Count excludes entries needing attention.
  If `otherOwnersExist`, show “Other accounts have drafts on this phone.”
- Photos stay on the phone once details sync. After a rep separately scans, exports
  or discards kept photos, acknowledge that choice with `offlineStore.remove(owner, id, revision)`.
  A false result means the entry changed. Refresh and keep the newer draft.
- Show “Waiting to sync” for waiting and “Syncing…” for creating or saving.
  Show “Sign in to sync” for `sign_in` or `onSignInRequired`.
  For attention use “This person was removed” (`lead_deleted`),
  “Review this draft” (`lead_conflict` or `lead_changed`),
  “Check the details” (`invalid_request`), “Draft too old to sync”
  (`capture_expired` or `invalid_captured_at`), or “Saved. Photos kept on this phone”
  (`photos_kept`). For other attention codes show “Sync needs attention”.
- For a rejected write keep the form and show “Phone storage is full”, “Phone storage
  is blocked”, or “Couldn’t save on this phone”. For `changed` show “Draft changed.
  Reopen it before saving.” Show “Saved” once sync completes or the photo-only state appears.

## Proposed offline shell

- Add a static, account-neutral `public/capture-offline.html` with a small client
  entry bundled from the Capture screen, and a narrowly scoped `public/capture-sw.js`.
  Register it while online in the app shell once the signed-in rep has opened Capture.
- Precache the HTML and its exact hashed JS, CSS and required font files in a cache
  named `insignar-capture-${buildId}`. Generate the allowlist at build time.
  Activate only after the whole cache is ready. Delete older Capture versions on activate.
- Use network first for Capture document navigation and fall back to the static shell
  on network failure. Serve only allowlisted assets from cache. Skip RSC, prefetch,
  API requests, authenticated HTML and all runtime responses. Keep photos and form
  fields in IndexedDB, outside Cache Storage.
- On sign-out, message the worker to clear all Capture caches and remove the local owner
  binding. Keep owner-scoped IndexedDB drafts for when that owner signs in again.
  Re-register and warm the shell after the next verified sign-in.
