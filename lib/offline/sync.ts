import { OFFLINE_RETRY_MS } from './contract';
import type { Draft, OfflineStore, PendingSave } from './store';

export class SyncFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'SyncFailure';
  }
}

export type SyncTransport = {
  account: () => Promise<string | null>;
  create: (draft: Draft) => Promise<void>;
  save: (draft: Draft, pending: PendingSave) => Promise<number>;
};

type SyncOptions = {
  store: OfflineStore;
  transport: SyncTransport;
  now?: () => number;
  random?: () => number;
  onSignInRequired?: () => void;
  withLock?: (run: () => Promise<void>) => Promise<void>;
};

/** One pass. The browser adapter schedules passes and translates HTTP responses. */
export async function runSync({
  store,
  transport,
  now = Date.now,
  random = Math.random,
  onSignInRequired,
  withLock = store.withSyncLock,
}: SyncOptions) {
  const run = async () => {
    const owner = await transport.account().catch((error: unknown) => {
      if (
        error instanceof SyncFailure &&
        (error.status === 0 || error.status === 429 || error.status >= 500)
      ) {
        return undefined;
      }
      throw error;
    });
    if (owner === undefined) return;
    if (!owner) {
      onSignInRequired?.();
      return;
    }

    const requireOwner = async () => {
      if ((await transport.account()) !== owner) throw new SyncFailure(401, 'sign_in');
    };
    for (const candidate of await store.listMine(owner)) {
      if (candidate.state === 'needs_attention' || candidate.nextTry > now()) continue;
      let draft = candidate;
      const update = (change: (current: Draft) => Draft) => store.update(owner, draft.id, change);
      try {
        const captureTime = Date.parse(draft.captured_at);
        if (!Number.isFinite(captureTime) || now() - captureTime >= OFFLINE_RETRY_MS) {
          throw new SyncFailure(422, 'capture_expired');
        }
        const creating = await update((current) => ({
          ...current,
          state: 'creating',
          lastError: null,
          attempts: current.attempts + 1,
        }));
        if (!creating) continue;
        draft = creating;
        await requireOwner();
        await transport.create(draft);

        // Repeat when the rep edits during a save. A busy form yields to the next pass.
        for (let pass = 0; pass < 3; pass++) {
          const saving = await update((current) => ({
            ...current,
            state: 'saving',
            pending: current.pending ?? {
              revision: current.revision,
              expected: current.serverRevision,
              token: crypto.randomUUID(),
              fields: current.fields,
            },
          }));
          if (!saving?.pending) break;
          draft = saving;
          await requireOwner();
          const serverRevision = await transport.save(saving, saving.pending);
          await requireOwner();
          const savedRevision = saving.pending.revision;
          const latest = await update((current) => ({
            ...current,
            serverRevision,
            // Keep the operation until removal commits. A reload between ACK
            // and removal can then replay it without submitting another edit.
            pending: current.revision === savedRevision ? current.pending : undefined,
            state:
              current.revision === savedRevision && current.photos.length
                ? 'needs_attention'
                : 'waiting',
            lastError:
              current.revision === savedRevision && current.photos.length ? 'photos_kept' : null,
            nextTry: 0,
          }));
          if (!latest) break;
          if (latest.revision === savedRevision && latest.photos.length === 0) {
            await requireOwner();
            if (await store.remove(owner, latest.id, savedRevision)) break;
          } else if (latest.revision === savedRevision) break;
          // An edit can land after the acknowledgement metadata commits but
          // before the compare-and-remove transaction starts.
          await update((current) =>
            current.revision === savedRevision ? current : { ...current, pending: undefined },
          );
        }
      } catch (error) {
        if (!(error instanceof SyncFailure)) throw error;
        const signIn = error.status === 401;
        const code = error.status === 410 ? 'lead_deleted' : error.code;
        const retry = error.status === 0 || error.status === 429 || error.status >= 500;
        await update((current) => {
          const edited =
            draft.revision !== current.revision ||
            (current.pending && current.pending.revision !== current.revision);
          const corrected = edited && code === 'invalid_request';
          const delay = Math.min(30_000 * 2 ** Math.min(current.attempts - 1, 6), 15 * 60_000);
          return {
            ...current,
            state: signIn || retry || corrected ? 'waiting' : 'needs_attention',
            lastError: signIn ? 'sign_in' : corrected ? null : code,
            nextTry: retry ? now() + delay * (0.75 + random() * 0.5) : 0,
            pending: code === 'invalid_request' ? undefined : current.pending,
          };
        });
        if (signIn) {
          onSignInRequired?.();
          return;
        }
      }
    }
  };
  await withLock(run);
}
