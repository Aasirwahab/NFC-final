import { captureDuplicate } from '@/lib/capture/duplicate';
import { syncRetryDelay } from './contract';
import type { Draft, OfflineStore, PendingSave } from './store';

export class SyncFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly data?: unknown,
  ) {
    super(code);
    this.name = 'SyncFailure';
  }
}

export type SyncTransport = {
  account: () => Promise<string | null>;
  create: (draft: Draft) => Promise<void>;
  save: (
    draft: Draft,
    pending: PendingSave,
  ) => Promise<number | { revision: number; joinedId: string }>;
};

type SyncOptions = {
  store: OfflineStore;
  transport: SyncTransport;
  now?: () => number;
  random?: () => number;
  onSignInRequired?: () => void;
  withLock?: (run: () => Promise<void>) => Promise<void>;
  signal?: AbortSignal;
  onApprovalRequired?: () => void;
  onError?: (error: unknown) => void;
};

function requiresApproval(error: unknown) {
  return error instanceof SyncFailure && error.status === 403 && error.code === 'not_approved';
}

function isRetryable(error: SyncFailure) {
  return error.status === 0 || error.status === 429 || error.status >= 500;
}

const leaseLost = Symbol('sync lease lost');

/** One pass. The browser adapter schedules passes and translates HTTP responses. */
export async function runSync({
  store,
  transport,
  now = Date.now,
  random = Math.random,
  onSignInRequired,
  withLock,
  signal,
  onApprovalRequired,
  onError,
}: SyncOptions) {
  const run = async (renew?: () => Promise<boolean>) => {
    const checkpoint = async () => {
      signal?.throwIfAborted();
      if (renew && !(await renew())) throw leaseLost;
      signal?.throwIfAborted();
    };

    if (signal?.aborted) return;
    let owner: string | null;
    try {
      owner = await transport.account();
    } catch (error) {
      if (signal?.aborted) return;
      if (requiresApproval(error)) {
        onApprovalRequired?.();
        return;
      }
      if (error instanceof SyncFailure && isRetryable(error)) return;
      throw error;
    }
    if (signal?.aborted) return;
    if (!owner) {
      onSignInRequired?.();
      return;
    }

    for (const candidate of await store.listMine(owner)) {
      if (signal?.aborted) return;
      if (candidate.state === 'needs_attention' || candidate.nextTry > now()) continue;
      let draft = candidate;
      let attemptStart: Draft | undefined;
      const update = (change: (current: Draft) => Draft) => store.update(owner, draft.id, change);
      try {
        await checkpoint();
        if ((await transport.account()) !== owner) throw new SyncFailure(401, 'sign_in');
        await checkpoint();
        const creating = await update((current) => {
          attemptStart = current;
          return { ...current, state: 'creating', lastError: null, attempts: current.attempts + 1 };
        });
        if (!creating) continue;
        draft = creating;
        await checkpoint();
        await transport.create(draft);

        // Repeat when the rep edits during a save. A busy form yields to the next pass.
        for (let pass = 0; pass < 3; pass++) {
          await checkpoint();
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
          await checkpoint();
          const receipt = await transport.save(saving, saving.pending);
          const serverRevision = typeof receipt === 'number' ? receipt : receipt.revision;
          const joinedTo = typeof receipt === 'number' ? saving.joinedTo : receipt.joinedId;
          await checkpoint();
          const savedRevision = saving.pending.revision;
          const latest = await update((current) => {
            // A successful join deleted the source. The returned revision is a replay
            // receipt, not the destination's revision. Review newer edits against that lead.
            if (joinedTo && current.revision !== savedRevision) {
              return {
                ...current,
                joinedTo,
                fields: { ...current.fields, join_capture: undefined },
                pending: undefined,
                state: 'needs_attention',
                lastError: 'lead_changed',
                nextTry: 0,
              };
            }
            return {
              ...current,
              serverRevision,
              joinedTo,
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
            };
          });
          if (!latest || latest.state === 'needs_attention') break;
          await checkpoint();
          if (latest.revision === savedRevision && latest.photos.length === 0) {
            if (joinedTo)
              await store.acknowledge(owner, latest.id, savedRevision, serverRevision, joinedTo);
            else await store.acknowledge(owner, latest.id, savedRevision, serverRevision);
            if (await store.remove(owner, latest.id, savedRevision)) break;
          } else if (latest.revision === savedRevision) break;
          if (joinedTo) break;
          // An edit can land after the acknowledgement metadata commits but
          // before the compare-and-remove transaction starts.
          await checkpoint();
          await update((current) =>
            current.revision === savedRevision ? current : { ...current, pending: undefined },
          );
        }
      } catch (error) {
        if (error === leaseLost || (renew && !(await renew()))) return;
        const previous = attemptStart;
        if (signal?.aborted) {
          if (previous) {
            await update((current) => {
              const retry = current.revision === previous.revision ? previous : current;
              return {
                ...current,
                state: 'waiting',
                attempts: retry.attempts,
                nextTry: retry.nextTry,
                lastError: retry.lastError,
              };
            });
          }
          return;
        }

        const failure = error instanceof SyncFailure ? error : undefined;
        const signIn = failure?.status === 401;
        const approval = requiresApproval(error);
        const code = failure?.status === 410 ? 'lead_deleted' : (failure?.code ?? 'sync_failed');
        const retry = !failure || isRetryable(failure) || approval;
        try {
          await update((current) => {
            const edited =
              draft.revision !== current.revision ||
              (current.pending && current.pending.revision !== current.revision);
            const duplicate = captureDuplicate(failure?.data);
            const corrected =
              edited &&
              ['invalid_request', 'duplicate_lead', 'capture_match_changed'].includes(code);
            const attempts = previous ? current.attempts : current.attempts + 1;
            return {
              ...current,
              state: signIn || retry || corrected ? 'waiting' : 'needs_attention',
              attempts,
              lastError: signIn ? 'sign_in' : corrected ? null : code,
              nextTry: retry ? now() + syncRetryDelay(attempts, random) : 0,
              pending: ['invalid_request', 'duplicate_lead', 'capture_match_changed'].includes(code)
                ? undefined
                : current.pending,
              duplicate: corrected ? undefined : (duplicate ?? undefined),
            };
          });
        } catch (storageError) {
          onError?.(storageError);
        }
        if (!failure) onError?.(error);
        if (signIn) {
          onSignInRequired?.();
          return;
        }
        if (approval) {
          onApprovalRequired?.();
          return;
        }
      }
    }
  };
  if (withLock) await withLock(run);
  else await store.withSyncLock(run);
}
