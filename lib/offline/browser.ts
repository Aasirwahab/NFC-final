'use client';

import { apiGet, apiSend, ApiError, NetworkError } from '@/lib/http/client';
import { isUuid } from '@/lib/domain/ids';
import { OFFLINE_OWNER_HEADER, syncRetryDelay } from './contract';
import { offlineStore } from './store';
import { runSync, SyncFailure, type SyncTransport } from './sync';

type SyncCallbacks = {
  onAccount?: (owner: string) => void;
  onSignInRequired?: () => void;
  onApprovalRequired?: (required: boolean) => void;
  onSettled?: () => void;
  onError?: (error: unknown) => void;
};

async function offlineRequest<T>(call: () => Promise<T>) {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ApiError) {
      const fallback =
        error.status === 410
          ? 'lead_deleted'
          : error.status === 422
            ? 'invalid_request'
            : `http_${error.status}`;
      throw new SyncFailure(error.status, error.code ?? fallback, error.data);
    }
    if (error instanceof NetworkError) throw new SyncFailure(0, 'network');
    if (error instanceof SyntaxError) throw new SyncFailure(502, 'invalid_response');
    throw error;
  }
}

function transport(stop: AbortSignal): SyncTransport {
  const options = { signal: stop, timeoutMs: 15_000 };
  const write = <T>(path: string, method: 'POST' | 'PATCH', owner: string, data: unknown) =>
    offlineRequest(() =>
      apiSend<T>(path, method, data, {
        ...options,
        headers: { [OFFLINE_OWNER_HEADER]: owner },
      }),
    );

  return {
    async account() {
      try {
        const data = await offlineRequest(() =>
          apiGet<{ owner?: unknown }>('/api/sessions/offline-account', options),
        );
        if (typeof data?.owner !== 'string' || !data.owner) {
          throw new SyncFailure(502, 'invalid_response');
        }
        return data.owner;
      } catch (error) {
        if (error instanceof SyncFailure && error.status === 401) return null;
        throw error;
      }
    },
    async create({ id, owner, captured_at, eventId, fields, pending, joinedTo }) {
      // The first sync already created the source before it got the duplicate
      // offer. A retried join may have deleted it before the phone got its ACK.
      if (joinedTo || (pending?.fields ?? fields).join_capture) return;
      const data = await write<{ id?: unknown }>('/api/sessions', 'POST', owner, {
        session_id: id,
        captured_at,
      });
      if (data?.id !== id) throw new SyncFailure(502, 'invalid_response');
      if (eventId) {
        await write('/api/sessions/' + encodeURIComponent(id) + '/event', 'POST', owner, {
          event_id: eventId,
        }).catch((error: unknown) => {
          // The event was removed meanwhile. The person still matters: keep the default event.
          if (!(error instanceof SyncFailure) || error.status !== 404) throw error;
        });
        await offlineStore.update(owner, id, (d) => ({ ...d, eventId: undefined }));
      }
    },
    async save({ id, owner, joinedTo }, { fields, token, expected }) {
      // A lost join acknowledgement replays the original operation on the source.
      // Only a reviewed edit with the live destination revision goes to the target.
      const target = fields.join_capture ? id : (joinedTo ?? id);
      const data = await write<{ revision?: unknown; joinedId?: unknown }>(
        `/api/sessions/${encodeURIComponent(target)}`,
        'PATCH',
        owner,
        {
          ...fields,
          offline: { expected_revision: expected, save_id: token },
        },
      );
      if (data?.revision !== expected + 1) throw new SyncFailure(502, 'invalid_response');
      return typeof data.joinedId === 'string' && isUuid(data.joinedId)
        ? { revision: data.revision, joinedId: data.joinedId }
        : data.revision;
    },
  };
}

/** Start once per mounted app shell, after the owning account is known to the app. */
export function startOfflineSync(callbacks: SyncCallbacks = {}) {
  const stop = new AbortController();
  const http = transport(stop.signal);
  const locks = navigator.locks;
  let running = false;
  let wakeAgain = false;
  let timer: number;
  let approvalAttempts = 0;
  let approvalRetryAt = 0;

  function wake() {
    if (
      stop.signal.aborted ||
      !navigator.onLine ||
      document.visibilityState !== 'visible' ||
      Date.now() < approvalRetryAt
    )
      return;
    if (running) {
      wakeAgain = true;
      return;
    }
    running = true;
    let checkedAccount = false;
    let approvalRequired = false;
    void runSync({
      store: offlineStore,
      signal: stop.signal,
      transport: {
        ...http,
        async account() {
          const owner = await http.account();
          if (owner && !stop.signal.aborted) callbacks.onAccount?.(owner);
          checkedAccount = true;
          return owner;
        },
      },
      onSignInRequired: callbacks.onSignInRequired,
      onError: callbacks.onError,
      onApprovalRequired() {
        approvalRequired = true;
        approvalRetryAt = Date.now() + syncRetryDelay(++approvalAttempts);
        if (approvalAttempts === 1) callbacks.onApprovalRequired?.(true);
      },
      withLock: locks
        ? async (run) => {
            await locks.request('insignar-offline-sync', { ifAvailable: true }, async (lock) => {
              if (lock) await run();
            });
          }
        : undefined,
    })
      .catch((error: unknown) => {
        if (!stop.signal.aborted) callbacks.onError?.(error);
      })
      .finally(() => {
        running = false;
        if (stop.signal.aborted) return;
        if (approvalAttempts && checkedAccount && !approvalRequired) {
          approvalAttempts = 0;
          approvalRetryAt = 0;
          callbacks.onApprovalRequired?.(false);
        }
        callbacks.onSettled?.();
        if (wakeAgain) {
          wakeAgain = false;
          wake();
        }
      });
  }

  function tick() {
    timer = window.setTimeout(tick, 50_000 + Math.random() * 20_000);
    wake();
  }

  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  const unsubscribe = offlineStore.onDraftSaved(wake);
  tick();

  return {
    wake,
    stop() {
      stop.abort();
      window.clearTimeout(timer);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      unsubscribe();
    },
  };
}
