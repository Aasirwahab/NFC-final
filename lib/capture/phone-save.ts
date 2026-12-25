import { sessionDetailsSchema, type SessionDetails } from '@/lib/schemas/sessions';
import { apiGet, apiSend, NetworkError } from '@/lib/http/client';
import { OFFLINE_OWNER_HEADER } from '@/lib/offline/contract';
import {
  offlineStore,
  OfflineStorageError,
  type Draft,
  type DraftInput,
} from '@/lib/offline/store';

export function startPerson(
  owner: string,
  eventId?: string,
): Pick<DraftInput, 'id' | 'owner' | 'captured_at' | 'eventId'> {
  return { owner, eventId, id: crypto.randomUUID(), captured_at: new Date().toISOString() };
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
export type CurrentEdit = SessionDetails & { details_revision: number };

export async function readSavedDetails(owner: string, id: string) {
  const { current } = await apiGet<{ current: CurrentEdit }>(
    '/api/sessions/' + id,
    captureOptions(owner),
  );
  return current;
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

/** True once the phone has handed this draft over. Sync starts as soon as a draft is stored. */
export async function draftSynced(
  { owner, id }: Pick<Draft, 'owner' | 'id'>,
  waitMs: number,
  store: Pick<typeof offlineStore, 'get'> = offlineStore,
) {
  const end = Date.now() + waitMs;
  for (;;) {
    const entry = await store.get(owner, id).catch(() => null);
    if (entry === undefined) return true;
    if (entry === null || entry.state === 'needs_attention') return false;
    if (Date.now() + 150 > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 150));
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
  replaceExpected = false,
) {
  const { owner, id } = input;
  if (!write) {
    const parsed = sessionDetailsSchema.safeParse(input.fields);
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Check the details');
  }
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
    return await store.putDraft(input, {
      expected,
      token: write ? token : undefined,
      resume: input.revision !== undefined,
      ...(replaceExpected ? { replaceExpected } : {}),
    });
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
    case 'duplicate_lead':
      return 'Possible duplicate · review to join';
    case 'capture_match_changed':
      return 'Matching lead changed · review';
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
