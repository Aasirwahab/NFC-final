import { describe, expect, it, vi } from 'vitest';
import { OfflineIdb } from '../helpers/offline-idb';
import { createOfflineStore } from '@/lib/offline/store';
import { runSync, SyncFailure, type SyncTransport } from '@/lib/offline/sync';

const seed = 0x5a0ff11e;
const alice = 'alice';
const bob = 'bob';

function randomFrom(initial: number) {
  let state = initial | 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

describe('offline capture store and sync', () => {
  it('commits before resolving, isolates owners, and rejects blocked or full storage', async () => {
    const idb = new OfflineIdb();
    const store = createOfflineStore(() => idb.factory);
    const id = crypto.randomUUID();
    const photo = { purpose: 'business_card', blob: new Blob(['photo']) };
    const draft = {
      id,
      owner: alice,
      captured_at: new Date().toISOString(),
      fields: { prospect_name: 'A' },
      photos: [photo],
    };
    let committed = false;
    idb.beforeCommit = () => {
      committed = true;
    };
    await store.putDraft(draft);
    expect(committed).toBe(true);
    expect(await (await store.get(alice, id))?.photos[0]?.blob.text()).toBe('photo');
    expect(await store.get(bob, id)).toBeUndefined();
    expect(await store.countWaiting(bob)).toBe(0);
    expect(await store.listMine(bob)).toEqual([]);
    expect(await store.remove(bob, id, 1)).toBe(false);
    expect(await store.storageStatus(bob)).toMatchObject({ otherOwnersExist: true });
    idb.full = true;
    await expect(store.putDraft({ ...draft, revision: 1 })).rejects.toMatchObject({
      reason: 'full',
    });
    expect((await store.get(alice, id))?.revision).toBe(1);
    const blocked = new OfflineIdb();
    blocked.blocked = true;
    await expect(createOfflineStore(() => blocked.factory).putDraft(draft)).rejects.toMatchObject({
      reason: 'blocked',
    });
  });

  it.each([401, 409, 410, 422, 429, 503])('keeps the entry on HTTP %s', async (status) => {
    const idb = new OfflineIdb();
    const store = createOfflineStore(() => idb.factory);
    const id = crypto.randomUUID();
    await store.putDraft({
      id,
      owner: alice,
      captured_at: new Date().toISOString(),
      fields: {},
      photos: [],
    });
    const transport: SyncTransport = {
      account: async () => alice,
      create: async () => {
        throw new SyncFailure(status, status === 410 ? 'lead_deleted' : 'test');
      },
      save: async () => {
        throw new Error('unexpected save');
      },
    };
    await runSync({ store, transport });
    const entry = await store.get(alice, id);
    expect(entry?.state).toBe([409, 410, 422].includes(status) ? 'needs_attention' : 'waiting');
    expect(entry?.lastError).toBe(
      status === 401 ? 'sign_in' : status === 410 ? 'lead_deleted' : 'test',
    );
  });

  it.each(Array.from({ length: 50 }, (_, trial) => trial))(
    'retains every draft through randomized reconnects (trial %i)',
    async (trial) => {
      const random = randomFrom(seed + trial);
      try {
        let time = Date.now();
        let account: string | null = alice;
        const idb = new OfflineIdb();
        const open = () => createOfflineStore(() => idb.factory);
        let store = open();
        const tab = open();
        const id = crypto.randomUUID();
        const bobId = crypto.randomUUID();
        const seedDraft = (owner: string, draftId: string) => ({
          id: draftId,
          owner,
          captured_at: new Date(time).toISOString(),
          fields: { prospect_name: owner },
          photos: [],
        });
        await store.putDraft(seedDraft(alice, id));
        await store.putDraft(seedDraft(bob, bobId));
        let deleted = false;
        let active = 0;
        let maxActive = 0;
        const leads = new Map<
          string,
          { owner: string; revision: number; name?: string | null; token?: string }
        >();
        const creates = new Map<string, number>();
        type Phase = 'account' | 'create' | 'save';
        let fault: { phase: Phase; point: 'before' | 'during' | 'after' } | undefined;
        let afterCommit: (() => Promise<void>) | undefined;
        const request = async <T>(phase: Phase, task: () => T) => {
          active++;
          maxActive = Math.max(maxActive, active);
          try {
            await Promise.resolve();
            const glitch = fault?.phase === phase ? fault.point : undefined;
            if (glitch) fault = undefined;
            if (glitch === 'before') throw new SyncFailure(0, 'network');
            await Promise.resolve();
            if (glitch === 'during') throw new SyncFailure(0, 'network');
            const result = task();
            if (phase === 'save' && afterCommit) {
              const edit = afterCommit;
              afterCommit = undefined;
              await edit();
            }
            if (glitch === 'after') throw new SyncFailure(0, 'network');
            return result;
          } finally {
            active--;
          }
        };
        const transport: SyncTransport = {
          account: () => request('account', () => account),
          create: (draft) =>
            request('create', () => {
              expect(draft.owner).toBe(account);
              if (draft.id === id && deleted) throw new SyncFailure(410, 'lead_deleted');
              if (!leads.has(draft.id)) {
                creates.set(draft.id, (creates.get(draft.id) ?? 0) + 1);
                leads.set(draft.id, { owner: draft.owner, revision: 0 });
              }
            }),
          save: (draft, pending) =>
            request('save', () => {
              expect(draft.owner).toBe(account);
              if (draft.id === id && deleted) throw new SyncFailure(410, 'lead_deleted');
              const lead = leads.get(draft.id)!;
              if (lead.token === pending.token && lead.revision === pending.expected + 1)
                return lead.revision;
              if (lead.revision !== pending.expected) throw new SyncFailure(409, 'lead_changed');
              lead.name = pending.fields.prospect_name;
              lead.token = pending.token;
              return ++lead.revision;
            }),
        };
        const run = (which = store) =>
          runSync({ store: which, transport, now: () => time, random });
        let latest = alice;
        const edit = async () => {
          const entry = await store.get(alice, id);
          if (!entry || entry.state === 'needs_attention') return;
          latest += ' updated';
          await store.putDraft({ ...entry, fields: { prospect_name: latest } });
        };
        const phases: Phase[] = ['account', 'create', 'save'];
        const points = ['before', 'during', 'after'] as const;
        const faults = phases.flatMap((phase) => points.map((point) => ({ phase, point })));
        const timeline = faults.filter((_, index) => index !== trial % faults.length);
        // Randomize fault ordering, with all nine phase/point pairs scheduled per trial.
        for (let i = timeline.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1));
          [timeline[i], timeline[j]] = [timeline[j]!, timeline[i]!];
        }
        timeline.unshift(faults[trial % faults.length]!);
        for (const [step, failure] of timeline.entries()) {
          fault = failure;
          account = step === 3 ? null : step === 5 ? bob : alice;
          if (step === 1 && trial % 2 === 0) {
            deleted = true;
            leads.delete(id);
          }
          if (step === 2) {
            idb.full = true;
            const rejected = seedDraft(alice, crypto.randomUUID());
            await expect(store.putDraft(rejected)).rejects.toMatchObject({ reason: 'full' });
            idb.full = false;
          }
          if (account === alice && random() < 0.7) afterCommit = edit;
          if (random() < 0.7) store = open();
          const runs = await Promise.allSettled([run(), run(tab)]);
          for (const result of runs) expect(result.status).toBe('fulfilled');
          if (step === 0) expect(fault).toBeUndefined();
          afterCommit = undefined;
          expect(await store.get(bob, id)).toBeUndefined();
          expect(await store.get(alice, bobId)).toBeUndefined();
          expect((await store.listMine(alice)).every((entry) => entry.owner === alice)).toBe(true);
          if (deleted) expect(leads.has(id)).toBe(false);
          else
            expect(
              (await store.get(alice, id))?.fields.prospect_name === latest ||
                leads.get(id)?.name === latest,
            ).toBe(true);
          for (const count of creates.values()) expect(count).toBe(1);
          time += 30 * 60_000;
        }
        fault = undefined;
        account = alice;
        await run();
        if (deleted) {
          expect(leads.has(id)).toBe(false);
          // An acknowledged save can already have removed the draft before server deletion.
          const kept = await store.get(alice, id);
          if (kept)
            expect(kept).toMatchObject({ state: 'needs_attention', lastError: 'lead_deleted' });
        } else {
          expect(await store.get(alice, id)).toBeUndefined();
          expect(leads.get(id)?.name).toBe(latest);
        }
        account = bob;
        await run();
        expect(leads.get(bobId)).toMatchObject({ owner: bob, name: bob });
        expect(maxActive).toBe(1);
      } catch (error) {
        throw new Error(`Offline trial failed: seed=${seed} trial=${trial}`, { cause: error });
      }
    },
  );
});

it('requests persistence once across tabs and keeps photos after both requests succeed', async () => {
  const idb = new OfflineIdb();
  let requests = 0;
  const storage = () =>
    ({
      persist: async () => {
        requests++;
        return true;
      },
      persisted: async () => requests > 0,
    }) as StorageManager;
  const store = createOfflineStore(() => idb.factory, storage);
  const secondTab = createOfflineStore(() => idb.factory, storage);
  const draft = {
    owner: alice,
    id: crypto.randomUUID(),
    captured_at: new Date().toISOString(),
    fields: {},
    photos: [{ purpose: 'badge', blob: new Blob(['badge']) }],
  };
  await Promise.all([
    store.putDraft(draft),
    secondTab.putDraft({ ...draft, id: crypto.randomUUID() }),
  ]);
  await runSync({
    store,
    transport: { account: async () => alice, create: async () => {}, save: async () => 1 },
  });
  expect(requests).toBe(1);
  expect(await store.storageStatus(alice)).toMatchObject({ persistent: true });
  expect(await store.countWaiting(alice)).toBe(0);
  const kept = (await store.get(alice, draft.id))!;
  expect(kept).toMatchObject({ state: 'needs_attention', lastError: 'photos_kept' });
  expect(await kept.photos[0]?.blob.text()).toBe('badge');
  expect(await store.remove(alice, kept.id, kept.revision)).toBe(true);
});

it('checks ownership once per draft and trusts the owner-scoped save acknowledgement', async () => {
  const store = createOfflineStore(() => new OfflineIdb().factory);
  const draft = await store.putDraft(newDraft('one'));
  let owner = alice;
  const account = vi.fn(async () => owner);
  await runSync({
    store,
    transport: {
      account,
      create: async () => {},
      save: async () => {
        owner = bob;
        return 1;
      },
    },
  });
  expect(account).toHaveBeenCalledTimes(2);
  expect(await store.get(alice, draft.id)).toBeUndefined();
});

function newDraft(id: string) {
  return { id, owner: alice, captured_at: new Date().toISOString(), fields: {}, photos: [] };
}

it('releases the IndexedDB transaction while a pass is waiting and skips a held lease', async () => {
  const idb = new OfflineIdb();
  const first = createOfflineStore(() => idb.factory);
  const second = createOfflineStore(() => idb.factory);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const other = vi.fn(async () => {});
  const running = first.withSyncLock(async () => {
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  const competing = second.withSyncLock(other);
  const completed = await Promise.race([
    competing.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 50)),
  ]);
  release.resolve();
  await Promise.all([running, competing]);
  expect(completed).toBe(true);
  expect(other).not.toHaveBeenCalled();
});

it('lets another tab take an expired lease and stops the old pass before PATCH', async () => {
  const idb = new OfflineIdb();
  const store = createOfflineStore(() => idb.factory);
  const second = createOfflineStore(() => idb.factory);
  await store.putDraft(newDraft('one'));
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const save = vi.fn(async () => 1);
  const clock = vi.spyOn(Date, 'now');
  const running = runSync({
    store,
    transport: {
      account: async () => alice,
      create: async () => {
        entered.resolve();
        await release.promise;
      },
      save,
    },
  });
  try {
    await entered.promise;
    clock.mockReturnValue(Date.now() + 10 * 60_000);
    const acquired = vi.fn(async () => {});
    const competing = second.withSyncLock(acquired);
    const completed = await Promise.race([
      competing.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    release.resolve();
    await Promise.all([running, competing]);
    expect(completed).toBe(true);
    expect(acquired).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    clock.mockRestore();
  }
});

it('restores an aborted save without an attempt or backoff and leaves the next draft untouched', async () => {
  const idb = new OfflineIdb();
  const store = createOfflineStore(() => idb.factory);
  const first = await store.putDraft(newDraft('first'));
  const second = await store.putDraft(newDraft('second'));
  const stop = new AbortController();
  const options = {
    store,
    signal: stop.signal,
    transport: {
      account: async () => alice,
      create: async () => {},
      save: async () => {
        stop.abort();
        throw new SyncFailure(0, 'network');
      },
    },
  };
  await runSync(options);
  expect(await store.get(alice, first.id)).toMatchObject({
    state: 'waiting',
    attempts: 0,
    nextTry: 0,
    lastError: null,
    pending: { revision: 1 },
  });
  expect(await store.get(alice, second.id)).toEqual(second);
});

it('restores the newer draft to waiting when stopped after an edit during create', async () => {
  const idb = new OfflineIdb();
  const store = createOfflineStore(() => idb.factory);
  const first = await store.putDraft(newDraft('first'));
  const stop = new AbortController();
  await runSync({
    store,
    signal: stop.signal,
    transport: {
      account: async () => alice,
      create: async () => {
        await store.putDraft({ ...first, fields: { prospect_name: 'Newer' } });
      },
      save: async () => {
        stop.abort();
        throw new SyncFailure(0, 'network');
      },
    },
  });
  expect(await store.get(alice, first.id)).toMatchObject({
    state: 'waiting',
    attempts: 0,
    nextTry: 0,
    revision: 2,
    fields: { prospect_name: 'Newer' },
  });
});

it.each(['create', 'save'] as const)(
  'recovers from an unexpected %s error and syncs later drafts',
  async (phase) => {
    const idb = new OfflineIdb();
    const store = createOfflineStore(() => idb.factory);
    const first = await store.putDraft(newDraft('first'));
    const second = await store.putDraft(newDraft('second'));
    const error = new Error('unexpected');
    const onError = vi.fn();
    const options = {
      store,
      onError,
      transport: {
        account: async () => alice,
        create: async (draft: typeof first) => {
          if (phase === 'create' && draft.id === first.id) throw error;
        },
        save: async (draft: typeof first) => {
          if (phase === 'save' && draft.id === first.id) throw error;
          return 1;
        },
      },
    };
    await runSync(options);
    expect(await store.get(alice, first.id)).toMatchObject({ state: 'waiting' });
    expect(await store.get(alice, second.id)).toBeUndefined();
    expect(onError).toHaveBeenCalledWith(error);
  },
);

it('lets the server decide capture age even if the phone clock jumped forward', async () => {
  const idb = new OfflineIdb();
  const store = createOfflineStore(() => idb.factory);
  const draft = await store.putDraft(newDraft('one'));
  await runSync({
    store,
    now: () => Date.parse(draft.captured_at) + 45 * 86_400_000,
    transport: { account: async () => alice, create: async () => {}, save: async () => 1 },
  });
  expect(await store.get(alice, draft.id)).toBeUndefined();
});

it('rechecks the lease after a stalled draft update before sending POST', async () => {
  const idb = new OfflineIdb();
  const store = createOfflineStore(() => idb.factory);
  await store.putDraft(newDraft('one'));
  const clock = vi.spyOn(Date, 'now');
  const update = store.update;
  const create = vi.fn(async () => {});
  vi.spyOn(store, 'update').mockImplementationOnce(async (...args) => {
    const draft = await update(...args);
    clock.mockReturnValue(Date.now() + 10 * 60_000);
    return draft;
  });
  try {
    await runSync({
      store,
      transport: { account: async () => alice, create, save: async () => 1 },
    });
    expect(create).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

it('recovers 10 saved people and their photos in a fresh offline capture instance', async () => {
  const idb = new OfflineIdb();
  const store = createOfflineStore(() => idb.factory);
  const capturedAt = Date.now();
  const names = Array.from({ length: 10 }, (_, i) => 'Attendee ' + (i + 1));
  for (const [index, name] of names.entries()) {
    await store.putDraft({
      id: crypto.randomUUID(),
      owner: alice,
      captured_at: new Date(capturedAt + index * 8000).toISOString(),
      fields: { prospect_name: name, custom_problems: 'Synthetic conversation' },
      photos: [{ purpose: 'business_card', blob: new Blob([name]) }],
    });
  }
  const reopened = createOfflineStore(() => idb.factory);
  const people = await reopened.listMine(alice);
  expect(people.map(({ fields }) => fields.prospect_name).sort()).toEqual([...names].sort());
  for (const person of people) {
    expect(await person.photos[0]?.blob.text()).toBe(person.fields.prospect_name);
  }
});
