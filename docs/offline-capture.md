# R5a Capture handoff

## Capture screen

- While online, bootstrap the owner from the verified app account. Remember only its ID
  for an offline launch. Clear that binding and the rendered form on sign-out or account
  switch. Open offline only after this phone has opened Capture online while signed in.
- Mount `startOfflineSync({ onSignInRequired, onApprovalRequired, onSettled: refresh, onError })`
  from `@/lib/offline/browser` in the app shell. Call `runner.stop()` on unmount or account switch.
  The runner wakes on start, a save in the same tab, reconnect, visibility and its 50–70 second timer.
  Saves in another tab can be picked up on the next timer, reconnect or visibility change.
  `onSettled` runs after each started pass completes, including a skipped pass when the lock is busy.
  Stopping cancels the pass and returns its in-flight draft to waiting without a retry penalty.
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
  Show “Sign in to sync” for `sign_in` or `onSignInRequired`. Show “Your account isn't approved yet”
  when `onApprovalRequired(true)` fires and clear it when it fires with `false`. The runner backs
  off while approval is pending and keeps drafts available.
  For attention use “This person was removed” (`lead_deleted`),
  “Review this draft” (`lead_conflict` or `lead_changed`),
  “Check the details” (`invalid_request`), “Check this draft’s capture date”
  (`invalid_captured_at`), or “Saved. Photos kept on this phone” (`photos_kept`).
  The server rejects new captures that are non-finite or at least 30 days old, uses server time
  for future dates, and acknowledges an existing lead before checking its capture date.
  For other attention codes show “Sync needs attention”.
- For a rejected write keep the form and show “Phone storage is full”, “Phone storage
  is blocked”, or “Couldn’t save on this phone”. For `changed` show “Draft changed.
  Reopen it before saving.” Show “Saved” once sync completes or the photo-only state appears.

## Migration

The migration holds a write-conflicting lock on `sessions` while it installs the trigger and
backfills voided sessions. Measure the backfill against a representative session count before a live apply.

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
