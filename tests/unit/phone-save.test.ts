import { expect, it, vi } from 'vitest';
import { createOfflineStore } from '@/lib/offline/store';
import { OfflineIdb } from '../helpers/offline-idb';
import { runSync } from '@/lib/offline/sync';
import { NetworkError } from '@/lib/http/client';
import { createPerson, saveCapture, visibleDrafts, startPerson } from '@/lib/capture/phone-save';

function setup() {
  const idb = new OfflineIdb();
  const store = createOfflineStore(() => idb.factory);
  const input = {
    ...startPerson('alice'),
    fields: { prospect_name: 'Ada', memorable_info: 'Blue' },
    photos: [{ purpose: 'business_card', blob: new Blob(['card']) }],
  };
  return { store, idb, input };
}
it('replays a timed out save and late success as one person and one operation', async () => {
  const { store, input } = setup();
  const people = new Set<string>(),
    writes = new Set<string>();
  let late = () => {};
  const saved = await saveCapture(
    input,
    0,
    async (id, operation, options) => {
      expect(options.timeoutMs).toBe(4000);
      late = () => {
        people.add(id);
        writes.add(operation.save_id);
      };
      throw new NetworkError(true);
    },
    store,
  );
  expect(saved?.id).toBe(input.id);
  late();
  await runSync({
    store,
    withLock: (run) => run(),
    transport: {
      account: async () => input.owner,
      create: async (d) => {
        people.add(d.id);
      },
      save: async (d, p) => {
        writes.add(p.token);
        return p.expected + 1;
      },
    },
  });
  expect([...people]).toEqual([input.id]);
  expect(writes.size).toBe(1);
  expect((await store.get(input.owner, input.id))?.lastError).toBe('photos_kept');
});
it('storage full leaves the current form and photo intact without advancing', async () => {
  const { idb, input, store } = setup();
  idb.full = true;
  const advance = vi.fn();
  await expect(saveCapture(input, 0, null, store).then(advance)).rejects.toThrow(
    'Phone storage is full',
  );
  expect(advance).not.toHaveBeenCalled();
  expect(input.fields.memorable_info).toBe('Blue');
  expect(await input.photos[0]!.blob.text()).toBe('card');
});
it('an account switch hides even a late list result and its count', async () => {
  const { input, store } = setup();
  await store.putDraft(input);
  const result = await store.listMine('alice');
  expect(visibleDrafts('alice', result)).toHaveLength(1);
  expect(visibleDrafts('bob', result)).toEqual([]);
});

it('cuts off a slow create at four seconds and sends the same id when it completes late', async () => {
  const { store, input } = setup();
  const people = new Set<string>();
  let late = () => {};
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal(
    'fetch',
    vi.fn((_path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body.captured_at).toBe(input.captured_at);
      late = () => people.add(body.session_id);
      return new Promise((_, reject) =>
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      );
    }),
  );
  try {
    const settled = vi.fn();
    const opening = createPerson(input).then(settled);
    await vi.advanceTimersByTimeAsync(3999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await opening;
    expect(settled).toHaveBeenCalledWith(null);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
  await saveCapture(input, 0, null, store);
  await runSync({
    store,
    withLock: (fn) => fn(),
    transport: {
      account: async () => input.owner,
      create: async (d) => {
        people.add(d.id);
      },
      save: async () => 1,
    },
  });
  late();
  expect([...people]).toEqual([input.id]);
});
