import { expect, it, vi } from 'vitest';
import { createOfflineStore } from '@/lib/offline/store';
import { OfflineIdb } from '../helpers/offline-idb';
import { runSync } from '@/lib/offline/sync';
import { NetworkError } from '@/lib/http/client';
import {
  createPerson,
  draftSynced,
  saveCapture,
  visibleDrafts,
  startPerson,
} from '@/lib/capture/phone-save';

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
it('wakes sync with the exact lost write, then saves a later edit after sync removed the open draft', async () => {
  const { store, input } = setup();
  const person = { ...input, photos: [], eventId: 'expo' };
  let token = '',
    pass: Promise<void> | undefined;
  const writes: number[] = [];
  const stop = store.onDraftSaved(() => {
    const first = store.get(person.owner, person.id);
    pass = runSync({
      store,
      withLock: (fn) => fn(),
      transport: {
        account: async () => person.owner,
        create: async () => {},
        save: async (_, p) => {
          writes.push(p.expected);
          return p.expected + 1;
        },
      },
    }).then(async () => {
      expect(await first).toMatchObject({
        serverRevision: 2,
        eventId: 'expo',
        pending: { expected: 2, token },
      });
    });
  });
  const draft = await saveCapture(
    person,
    2,
    async (_, op) => {
      token = op.save_id;
      throw new NetworkError(true);
    },
    store,
  );
  stop();
  await pass;
  const next = await saveCapture(
    { ...person, revision: draft!.revision, fields: { prospect_name: 'Later' } },
    2,
    null,
    store,
  );
  expect(next).toMatchObject({ serverRevision: 3, fields: { prospect_name: 'Later' } });
  expect(writes).toEqual([2]);
});
it('removes only the read photo and rejects a stale repeat', async () => {
  const { store, input } = setup();
  await store.putDraft({
    ...input,
    photos: [...input.photos, { purpose: 'business_card', blob: new Blob(['second']) }],
  });
  await store.update(input.owner, input.id, (d) => ({
    ...d,
    state: 'needs_attention',
    lastError: 'photos_kept',
  }));
  expect(await store.consumePhoto(input.owner, input.id, 1, 0)).toBe(true);
  expect(await store.consumePhoto(input.owner, input.id, 1, 0)).toBe(false);
  expect(await (await store.get(input.owner, input.id))?.photos[0]?.blob.text()).toBe('second');
  expect(await store.consumePhoto(input.owner, input.id, 2, 0)).toBe(true);
  expect(await store.get(input.owner, input.id)).toBeUndefined();
});
it.each([{ prospect_email: 'bad' }, { linkedin_url: 'invalid' }, { prospect_website: 'bad' }])(
  'validates %o even with a photo',
  async (fields) => {
    const { input, store } = setup();
    await expect(saveCapture({ ...input, fields }, 0, null, store)).rejects.toThrow();
    expect(await store.listMine(input.owner)).toEqual([]);
  },
);
it('replays a late automatic commit before the subsequent manual Save without overwriting it', async () => {
  const { store, input } = setup();
  const person = { ...input, photos: [] };
  let revision = 2;
  let committed = '';
  const names: string[] = [];
  const commit = (expected: number, token: string, name: string) => {
    if (committed === token) return revision;
    if (expected !== revision) throw new Error('conflict');
    names.push(name);
    committed = token;
    return ++revision;
  };
  let late = () => {};
  const saved = await saveCapture(
    person,
    2,
    async (_, op) => {
      late = () => {
        commit(op.expected_revision, op.save_id, 'Ada');
      };
      throw new NetworkError(true);
    },
    store,
  );
  late();
  await saveCapture(
    { ...person, revision: saved!.revision, fields: { prospect_name: 'Later' } },
    2,
    null,
    store,
  );
  await runSync({
    store,
    withLock: (run) => run(),
    transport: {
      account: async () => person.owner,
      create: async () => {},
      save: async (_, p) => commit(p.expected, p.token, p.fields.prospect_name!),
    },
  });
  expect(names).toEqual(['Ada', 'Later']);
  expect(revision).toBe(4);
  expect(await store.get(person.owner, person.id)).toBeUndefined();
});

it('knows when a draft has reached the server, and never waits past its limit', async () => {
  vi.useFakeTimers();
  try {
    const draft = { owner: 'alice', id: 'a' };
    const get = vi.fn().mockResolvedValueOnce({ state: 'saving' }).mockResolvedValue(undefined);
    const sent = draftSynced(draft, 2000, { get });
    await vi.advanceTimersByTimeAsync(200);
    expect(await sent).toBe(true);

    const stuck = draftSynced(draft, 2000, { get: vi.fn().mockResolvedValue({ state: 'saving' }) });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await stuck).toBe(false);

    const review = { get: vi.fn().mockResolvedValue({ state: 'needs_attention' }) };
    expect(await draftSynced(draft, 2000, review)).toBe(false);
    const blocked = { get: vi.fn().mockRejectedValue(new Error('blocked')) };
    expect(await draftSynced(draft, 2000, blocked)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
