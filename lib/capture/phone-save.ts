import { apiSend, NetworkError } from '@/lib/http/client';
import { OFFLINE_OWNER_HEADER } from '@/lib/offline/contract';
import {
  offlineStore,
  OfflineStorageError,
  type Draft,
  type DraftInput,
} from '@/lib/offline/store';

export function startPerson(owner: string) {
  return { owner, id: crypto.randomUUID(), captured_at: new Date().toISOString() };
}
export function visibleDrafts(owner: string, drafts: Draft[]) {
  return drafts.filter((d) => d.owner === owner);
}
export function storageMessage(error: unknown) {
  if (error instanceof OfflineStorageError) {
    if (error.reason === 'full') return 'Phone storage is full';
    if (error.reason === 'blocked' || error.reason === 'unavailable')
      return 'Phone storage is blocked';
    if (error.reason === 'changed') return 'Draft changed. Reopen it before saving.';
  }
  return 'Couldn’t save on this phone';
}
export function captureOptions(owner: string) {
  return { timeoutMs: 4000, headers: { [OFFLINE_OWNER_HEADER]: owner } };
}
export async function createPerson(person: ReturnType<typeof startPerson>) {
  if (navigator.onLine === false) return null;
  try {
    return await apiSend<{ id: string }>(
      '/api/sessions',
      'POST',
      { session_id: person.id, captured_at: person.captured_at },
      captureOptions(person.owner),
    );
  } catch (error) {
    if (error instanceof NetworkError) return null;
    throw error;
  }
}

type Write = (
  id: string,
  operation: { expected_revision: number; save_id: string },
  options: ReturnType<typeof captureOptions>,
) => Promise<unknown>;
export async function saveCapture(
  input: DraftInput,
  expected: number,
  write: Write | null,
  store = offlineStore,
) {
  const { owner, id, fields } = input;
  const token = crypto.randomUUID();
  if (write) {
    try {
      await write(id, { expected_revision: expected, save_id: token }, captureOptions(owner));
      return null;
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error;
    }
  }
  try {
    const draft = await store.putDraft(input);
    if (!write && !expected) return draft;
    // Reuse the exact PATCH operation if the reply was lost. Never replace
    // a pending operation from a concurrent runner or a newer edit.
    return (
      (await store.update(owner, id, (current) =>
        current.revision !== draft.revision || current.pending
          ? current
          : {
              ...current,
              serverRevision: expected,
              pending: { revision: draft.revision, expected, token, fields },
            },
      )) ?? draft
    );
  } catch (error) {
    throw new Error(storageMessage(error), { cause: error });
  }
}

export function draftStatus(d: Draft, signIn = false) {
  if (d.lastError === 'photos_kept') return 'Saved. Photos kept on this phone';
  if (signIn || d.lastError === 'sign_in') return 'Sign in to sync';
  if (d.state === 'waiting') return 'Waiting to sync';
  if (d.state !== 'needs_attention') return 'Syncing…';
  switch (d.lastError) {
    case 'lead_deleted':
      return 'This person was removed';
    case 'lead_conflict':
    case 'lead_changed':
      return 'Review this draft';
    case 'invalid_request':
      return 'Check the details';
    case 'capture_expired':
    case 'invalid_captured_at':
      return 'Draft too old to sync';
    default:
      return 'Sync needs attention';
  }
}
