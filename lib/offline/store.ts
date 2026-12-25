import type { CaptureDuplicate } from '@/lib/capture/duplicate';
import type { SessionDetails } from '@/lib/schemas/sessions';

export type DraftFields = Partial<SessionDetails> & {
  // Older pending saves can still contain these flags. The server ignores them.
  finder_card?: true;
  finder_profile?: true;
  scan_receipt?: string;
  capture_run?: true;
  capture_email_shared?: true;
  capture_email_reviewed?: true;
  join_capture?: string;
};
export type KeptPhoto = { purpose: string; blob: Blob };
export type DraftState = 'waiting' | 'creating' | 'saving' | 'needs_attention';

export type DraftInput = {
  eventId?: string;
  id: string;
  owner: string;
  captured_at: string;
  fields: DraftFields;
  photos: KeptPhoto[];
  /** Required when editing a draft. Use the revision returned by get or putDraft. */
  revision?: number;
};

export type PendingSave = {
  revision: number;
  expected: number;
  token: string;
  fields: DraftFields;
};

export type Draft = Omit<DraftInput, 'revision'> & {
  revision: number;
  state: DraftState;
  attempts: number;
  nextTry: number;
  lastError: string | null;
  serverRevision: number;
  pending?: PendingSave;
  duplicate?: CaptureDuplicate;
  joinedTo?: string;
};

export class OfflineStorageError extends Error {
  constructor(readonly reason: 'full' | 'blocked' | 'unavailable' | 'failed' | 'changed') {
    super(reason);
    this.name = 'OfflineStorageError';
  }
}

function storageError(error: unknown) {
  if (error instanceof OfflineStorageError) return error;
  const name = (error as DOMException | undefined)?.name;
  if (name === 'QuotaExceededError') return new OfflineStorageError('full');
  if (name === 'SecurityError' || name === 'InvalidStateError' || name === 'NotSupportedError') {
    return new OfflineStorageError('unavailable');
  }
  return new OfflineStorageError('failed');
}

const DRAFTS = 'drafts';
const LOCK = 'runner';
const SYNC_LEASE_MS = 60_000;
type SyncLease = { holder: string; expiresAt: number };
const META = 'metadata';

export function createOfflineStore(
  indexedDb = () => globalThis.indexedDB,
  storage = () => globalThis.navigator?.storage,
) {
  let opening: Promise<IDBDatabase> | undefined;
  const listeners = new Set<() => void>();

  function open() {
    if (!opening) {
      opening = new Promise<IDBDatabase>((resolve, reject) => {
        const factory = indexedDb();
        if (!factory) throw new OfflineStorageError('unavailable');
        const request = factory.open('insignar-capture', 1);
        let blocked = false;
        request.onblocked = () => {
          blocked = true;
          reject(new OfflineStorageError('blocked'));
        };
        request.onerror = () => reject(storageError(request.error));
        request.onupgradeneeded = () => {
          request.result
            .createObjectStore(DRAFTS, { keyPath: ['owner', 'id'] })
            .createIndex('owner', 'owner');
          request.result.createObjectStore(LOCK);
          request.result.createObjectStore(META);
        };
        request.onsuccess = () => {
          const db = request.result;
          if (blocked) {
            db.close();
            return;
          }
          db.onversionchange = db.onclose = () => {
            db.close();
            opening = undefined;
          };
          resolve(db);
        };
      }).catch((error) => {
        opening = undefined;
        throw storageError(error);
      });
    }
    return opening;
  }

  async function transact<T>(
    name: string,
    mode: IDBTransactionMode,
    work: (
      store: IDBObjectStore,
      finish: (result: T) => void,
      fail: (error: unknown) => void,
    ) => void,
  ): Promise<T> {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        // Strict durability is a browser hint. Older engines use their default.
        try {
          tx = db.transaction(name, mode, { durability: 'strict' });
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          tx = db.transaction(name, mode);
        }
      } catch (error) {
        reject(storageError(error));
        return;
      }
      let result: T;
      let failure: unknown;
      const finish = (value: T) => {
        result = value;
      };
      const fail = (error: unknown) => {
        failure = error;
        try {
          tx.abort();
        } catch {
          reject(storageError(error));
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(storageError(failure ?? tx.error));
      try {
        work(tx.objectStore(name), finish, fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  function get(owner: string, id: string) {
    return transact<Draft | undefined>(DRAFTS, 'readonly', (store, finish) => {
      const read = store.get([owner, id]);
      read.onsuccess = () => finish(read.result);
    });
  }

  function listMine(owner: string) {
    return transact<Draft[]>(DRAFTS, 'readonly', (store, finish) => {
      const read = store.index('owner').getAll(owner);
      read.onsuccess = () => finish(read.result);
    });
  }

  function write<T>(
    owner: string,
    id: string,
    change: (entry: Draft | undefined, store: IDBObjectStore) => T,
  ) {
    return transact<T>(DRAFTS, 'readwrite', (store, finish, fail) => {
      const read = store.get([owner, id]);
      read.onsuccess = () => {
        try {
          finish(change(read.result, store));
        } catch (error) {
          fail(error);
        }
      };
    });
  }

  async function requestPersistence() {
    const api = storage();
    if (!api?.persist) return;
    // Reserve the request across tabs before calling the browser.
    const first = await transact<boolean>(META, 'readwrite', (store, finish) => {
      const read = store.get('persistence-requested');
      read.onsuccess = () => {
        if (!read.result) store.put(true, 'persistence-requested');
        finish(!read.result);
      };
    });
    if (first) await api.persist();
  }

  function acknowledged(owner: string, id: string) {
    return transact<{ revision: number; serverRevision: number; joinedTo?: string } | undefined>(
      META,
      'readonly',
      (store, finish) => {
        const read = store.get(['ack', owner, id]);
        read.onsuccess = () => finish(read.result);
      },
    );
  }

  async function putDraft(
    input: DraftInput,
    operation?: {
      expected: number;
      token?: string;
      resume?: boolean;
      duplicate?: CaptureDuplicate;
      replaceExpected?: boolean;
    },
  ) {
    const { owner, id, fields, photos, captured_at, revision } = input;
    const duplicate = operation?.duplicate;
    // The first observer must see the exact operation whose response was lost.
    const commit = (receipt?: number) =>
      write(owner, id, (entry, store) => {
        const nextRevision = (revision ?? 0) + 1;
        if (
          (receipt === undefined ? revision !== entry?.revision : !!entry) ||
          // Once joined, a stale form must not overwrite the acknowledgement before
          // compare-and-remove. Only an explicit destination conflict can be edited.
          (entry?.joinedTo && entry.lastError !== 'lead_changed') ||
          (entry && entry.captured_at !== captured_at) ||
          (operation?.replaceExpected && entry?.lastError !== 'lead_changed')
        ) {
          throw new OfflineStorageError('changed');
        }
        const keepAttention =
          entry?.state === 'needs_attention' &&
          !operation?.replaceExpected &&
          !['invalid_request', 'photos_kept', 'duplicate_lead', 'capture_match_changed'].includes(
            entry.lastError ?? '',
          );
        const next: Draft = {
          owner,
          id,
          fields: entry?.joinedTo ? { ...fields, join_capture: undefined } : fields,
          joinedTo: entry?.joinedTo,
          photos,
          captured_at,
          revision: nextRevision,
          eventId: entry ? entry.eventId : receipt === undefined ? input.eventId : undefined,
          state: duplicate ? 'needs_attention' : keepAttention ? entry.state : 'waiting',
          lastError: duplicate ? 'duplicate_lead' : keepAttention ? entry.lastError : null,
          attempts: 0,
          nextTry: 0,
          serverRevision: operation?.replaceExpected
            ? operation.expected
            : (entry?.serverRevision ?? receipt ?? operation?.expected ?? 0),
          pending:
            (operation?.replaceExpected ||
            entry?.lastError === 'duplicate_lead' ||
            entry?.lastError === 'capture_match_changed'
              ? undefined
              : entry?.pending) ??
            (operation?.token
              ? {
                  expected: operation.expected,
                  token: operation.token,
                  fields,
                  revision: nextRevision,
                }
              : undefined),
        };
        if (duplicate) {
          next.duplicate = duplicate;
          next.pending = undefined;
        }
        store.put(next);
        return next;
      });
    const draft = await commit().catch(async (error) => {
      if (
        !operation?.resume ||
        revision === undefined ||
        !(error instanceof OfflineStorageError) ||
        error.reason !== 'changed'
      )
        throw error;
      // A form may outlive the successful sync that removed its draft.
      const ack = await acknowledged(owner, id);
      if (ack?.revision !== revision || ack.joinedTo) throw error;
      return commit(ack.serverRevision);
    });
    void requestPersistence().catch(() => {});
    for (const notify of listeners) notify();
    return draft;
  }

  function remove(owner: string, id: string, revision: number) {
    return write(owner, id, (entry, store) => {
      if (!entry || entry.revision !== revision) return false;
      store.delete([owner, id]);
      return true;
    });
  }

  async function acceptSaved(
    owner: string,
    id: string,
    revision: number,
    serverRevision: number,
    fields: SessionDetails,
  ) {
    const draft = await write(owner, id, (entry, store) => {
      if (!entry || entry.revision !== revision || entry.lastError !== 'lead_changed')
        throw new OfflineStorageError('changed');
      if (!entry.photos.length) {
        store.delete([owner, id]);
        return undefined;
      }
      const next: Draft = {
        ...entry,
        fields,
        revision: revision + 1,
        serverRevision,
        pending: undefined,
        state: 'needs_attention',
        lastError: 'photos_kept',
      };
      store.put(next);
      return next;
    });
    for (const notify of listeners) notify();
    return draft;
  }

  async function storageStatus(owner: string) {
    const otherOwnersExist = await transact<boolean>(DRAFTS, 'readonly', (store, finish) => {
      const count = store.count();
      const mine = store.index('owner').count(owner);
      mine.onsuccess = () => finish(count.result > mine.result);
    });
    let persistent: boolean | null = null;
    try {
      persistent = (await storage()?.persisted?.()) ?? null;
    } catch {}
    return { otherOwnersExist, persistent };
  }

  // The IndexedDB fallback offers best-effort mutual exclusion. Server create
  // and save IDs make repeats safe if a request outlives its lease.
  async function withSyncLock(run: (renew: () => Promise<boolean>) => Promise<void>): Promise<void>;
  async function withSyncLock(run: () => Promise<void>): Promise<void>;
  async function withSyncLock(run: (renew: () => Promise<boolean>) => Promise<void>) {
    const holder = crypto.randomUUID();
    function changeLease(change: (lease: SyncLease | undefined, time: number) => boolean) {
      return transact<boolean>(LOCK, 'readwrite', (store, finish, fail) => {
        const request = store.get(LOCK);
        request.onsuccess = () => {
          try {
            const time = Date.now();
            const lease = request.result as SyncLease | undefined;
            const keep = change(lease, time);
            if (keep) store.put({ holder, expiresAt: time + SYNC_LEASE_MS }, LOCK);
            else if (lease?.holder === holder) store.delete(LOCK);
            finish(keep);
          } catch (error) {
            fail(error);
          }
        };
      });
    }

    if (!(await changeLease((lease, time) => !lease || lease.expiresAt <= time))) return;
    try {
      await run(() =>
        changeLease((lease, time) => lease?.holder === holder && lease.expiresAt > time),
      );
    } finally {
      // A failed release expires on its own.
      await changeLease(() => false).catch(() => {});
    }
  }

  return {
    putDraft,
    acceptSaved,
    acknowledged,
    acknowledge(
      owner: string,
      id: string,
      revision: number,
      serverRevision: number,
      joinedTo?: string,
    ) {
      return transact<void>(META, 'readwrite', (store, finish) => {
        store.put({ revision, serverRevision, joinedTo }, ['ack', owner, id]);
        finish();
      });
    },
    consumePhoto(owner: string, id: string, revision: number, index: number) {
      return write(owner, id, (entry, store) => {
        if (
          !entry ||
          entry.revision !== revision ||
          entry.lastError !== 'photos_kept' ||
          !entry.photos[index]
        )
          return false;
        const photos = entry.photos.filter((_, i) => index !== i);
        if (photos.length)
          store.put({ ...entry, photos, revision: revision + 1, pending: undefined });
        else store.delete([owner, id]);
        return true;
      });
    },
    get,
    listMine,
    remove,
    storageStatus,
    withSyncLock,
    async countWaiting(owner: string) {
      return (await listMine(owner)).filter((entry) => entry.state !== 'needs_attention').length;
    },
    onDraftSaved(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Sync metadata updates cannot replace user input or bring a removed draft back. */
    update(owner: string, id: string, change: (entry: Draft) => Draft) {
      return write(owner, id, (current, store) => {
        if (!current) return undefined;
        const next = change(current);
        store.put(next);
        return next;
      });
    },
  };
}

export type OfflineStore = ReturnType<typeof createOfflineStore>;
export const offlineStore = createOfflineStore();
