import { describe, expect, it } from 'vitest';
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

it('checks account again after save and leaves the acknowledgement recoverable after sign-out', async () => {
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
  let owner = alice;
  let acknowledgements = 0;
  let committed: string | undefined;
  const transport: SyncTransport = {
    account: async () => owner,
    create: async (draft) => {
      expect(draft.owner).toBe(owner);
    },
    save: async (draft, pending) => {
      expect(draft.owner).toBe(owner);
      if (committed) expect(pending.token).toBe(committed);
      else {
        committed = pending.token;
        acknowledgements++;
        owner = bob;
      }
      return 1;
    },
  };
  await runSync({ store, transport });
  expect(await store.get(bob, id)).toBeUndefined();
  expect(await store.get(alice, id)).toMatchObject({ lastError: 'sign_in', revision: 1 });
  owner = alice;
  await runSync({ store, transport });
  expect(await store.get(alice, id)).toBeUndefined();
  expect(acknowledgements).toBe(1);
});
