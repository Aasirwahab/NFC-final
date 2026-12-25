import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OfflineIdb } from '../helpers/offline-idb';

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    }),
  );
  vi.stubGlobal('indexedDB', new OfflineIdb().factory);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(['account', 'write'])(
  'backs off a 403 during %s and signals approval once until recovery',
  async (phase) => {
    const { startOfflineSync } = await import('@/lib/offline/browser');
    const { offlineStore } = await import('@/lib/offline/store');
    const owner = 'rep';
    const draft = await offlineStore.putDraft({
      id: 'draft',
      owner,
      captured_at: new Date().toISOString(),
      fields: {},
      photos: [],
    });
    let approved = false;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const account = url.endsWith('/offline-account');
      if (!approved && (phase === 'account' ? account : !account)) {
        return Response.json({ error: 'not_approved' }, { status: 403 });
      }
      return Response.json(
        account ? { owner } : init?.method === 'POST' ? { id: draft.id } : { revision: 1 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const onApprovalRequired = vi.fn();
    const onSettled = vi.fn();
    const onError = vi.fn();
    const callbacks = { onApprovalRequired, onSettled, onError };
    const runner = startOfflineSync(callbacks);
    try {
      await vi.waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
      expect(onApprovalRequired.mock.calls).toEqual([[true]]);
      expect(onError).not.toHaveBeenCalled();
      expect(await offlineStore.get(owner, draft.id)).toMatchObject({ state: 'waiting' });
      const requests = fetchMock.mock.calls.length;
      runner.wake();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fetchMock).toHaveBeenCalledTimes(requests);
      vi.setSystemTime(Date.now() + 40_000);
      runner.wake();
      await vi.waitFor(() => expect(onSettled).toHaveBeenCalledTimes(2));
      expect(onApprovalRequired.mock.calls).toEqual([[true]]);
      approved = true;
      vi.setSystemTime(Date.now() + 85_000);
      runner.wake();
      await vi.waitFor(() => expect(onApprovalRequired.mock.calls).toEqual([[true], [false]]));
      expect(await offlineStore.get(owner, draft.id)).toBeUndefined();
    } finally {
      runner.stop();
    }
  },
);

it('reviews edits made during a join against the destination, retaining photos after reload', async () => {
  const { startOfflineSync } = await import('@/lib/offline/browser');
  const { offlineStore } = await import('@/lib/offline/store');
  const owner = 'rep';
  const target = crypto.randomUUID();
  const source = await offlineStore.putDraft({
    id: crypto.randomUUID(),
    owner,
    captured_at: new Date().toISOString(),
    fields: { prospect_name: 'Sarah', capture_run: true, join_capture: target },
    photos: [{ purpose: 'card', blob: new Blob(['photo']) }],
  });
  const saves: string[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/offline-account')) return Response.json({ owner });
    saves.push(url);
    if (saves.length === 1) {
      await offlineStore.putDraft({
        ...source,
        fields: { ...source.fields, prospect_name: 'Sarah Lee' },
      });
      return Response.json({ revision: 1, joinedId: target });
    }
    const body = JSON.parse(String(init?.body));
    expect(body.offline.expected_revision).toBe(7);
    expect(body.join_capture).toBeUndefined();
    return Response.json({ revision: 8 });
  });
  vi.stubGlobal('fetch', fetchMock);
  const onSettled = vi.fn();
  const runner = startOfflineSync({ onSettled });
  try {
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalled());
  } finally {
    runner.stop();
  }
  vi.resetModules();
  const { offlineStore: restored } = await import('@/lib/offline/store');
  const conflict = (await restored.get(owner, source.id))!;
  expect(conflict).toMatchObject({
    joinedTo: target,
    state: 'needs_attention',
    lastError: 'lead_changed',
    fields: { prospect_name: 'Sarah Lee' },
  });
  expect(saves).toEqual(['/api/sessions/' + source.id]);
  await restored.putDraft(conflict, { expected: 7, replaceExpected: true });
  const reloaded = await import('@/lib/offline/browser');
  const retry = reloaded.startOfflineSync();
  try {
    await vi.waitFor(async () =>
      expect(await restored.get(owner, source.id)).toMatchObject({
        joinedTo: target,
        lastError: 'photos_kept',
        serverRevision: 8,
      }),
    );
    expect(saves).toEqual(['/api/sessions/' + source.id, '/api/sessions/' + target]);
    expect(await conflict.photos[0]!.blob.text()).toBe('photo');
  } finally {
    retry.stop();
  }
});

it('aborts the in-flight fetch on stop and does not start the next draft', async () => {
  const { startOfflineSync } = await import('@/lib/offline/browser');
  const { offlineStore } = await import('@/lib/offline/store');
  const owner = 'rep';
  const input = { owner, captured_at: new Date().toISOString(), fields: {}, photos: [] };
  const first = await offlineStore.putDraft({ ...input, id: 'first' });
  const second = await offlineStore.putDraft({ ...input, id: 'second' });
  const saving = Promise.withResolvers<AbortSignal>();
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/offline-account')) return Response.json({ owner });
    if (init?.method === 'POST') return Response.json({ id: first.id });
    const signal = init!.signal!;
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      saving.resolve(signal);
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  const onError = vi.fn();
  const runner = startOfflineSync({ onError });
  try {
    const fetchSignal = await saving.promise;
    runner.stop();
    expect(fetchSignal.aborted).toBe(true);
    await vi.waitFor(async () =>
      expect(await offlineStore.get(owner, first.id)).toMatchObject({
        state: 'waiting',
        attempts: 0,
        nextTry: 0,
        lastError: null,
      }),
    );
    expect(await offlineStore.get(owner, second.id)).toEqual(second);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(onError).not.toHaveBeenCalled();
  } finally {
    runner.stop();
  }
});
it.each([false, true])('files an offline event lead first; event deleted: %s', async (gone) => {
  const { startOfflineSync } = await import('@/lib/offline/browser');
  const { offlineStore } = await import('@/lib/offline/store');
  await offlineStore.putDraft({
    id: 'test',
    owner: 'rep',
    eventId: 'expo',
    photos: [],
    fields: {},
    captured_at: new Date().toISOString(),
  });
  const writes: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('offline-account')) return Response.json({ owner: 'rep' });
    writes.push(url);
    if (url.endsWith('/event')) {
      expect(JSON.parse(String(init.body))).toEqual({ event_id: 'expo' });
      if (gone) return Response.json({ error: 'not_found' }, { status: 404 });
    }
    return Response.json({ id: 'test', revision: 1 });
  });
  const done = vi.fn();
  const runner = startOfflineSync({ onSettled: done });
  try {
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(writes).toEqual(['/api/sessions', '/api/sessions/test/event', '/api/sessions/test']);
    expect(await offlineStore.get('rep', 'test')).toBeUndefined();
  } finally {
    runner.stop();
  }
});
