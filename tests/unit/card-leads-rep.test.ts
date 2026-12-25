import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  calls: [] as string[],
  deleted: [] as { id: string }[],
  rows: [] as unknown[],
  rep: { userId: 'rep-1', confirmedEmail: 'rep@example.com' } as { userId: string } | null,
}));

vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      const chain =
        (name: string) =>
        (...args: unknown[]) => {
          state.calls.push(`${table}.${name}(${args.join(',')})`);
          return q;
        };
      for (const m of ['select', 'eq', 'order', 'limit', 'delete']) q[m] = chain(m);
      q.throwOnError = async () => ({
        data: state.calls.some((c) => c.includes('.delete(')) ? state.deleted : state.rows,
      });
      return q;
    },
  }),
}));
vi.mock('@/lib/db/server', () => ({ getRep: async () => state.rep }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));

import { DELETE } from '@/app/api/card-leads/[id]/route';
import { deleteCardLead, listCardLeads } from '@/lib/db/card-leads';

const ID = '11111111-1111-4111-8111-111111111111';
const del = (id: string) =>
  DELETE(new Request('https://example.com/x', { method: 'DELETE' }), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  state.calls = [];
  state.deleted = [];
  state.rows = [];
  state.rep = { userId: 'rep-1' };
});

describe('the rep’s shared details', () => {
  it('lists only the signed-in owner’s leads, newest first, with the card code', async () => {
    state.rows = [
      {
        id: ID,
        name: 'Tom',
        email: 't@x.co',
        phone: null,
        company: null,
        note: null,
        card_unverified: false,
        created_at: '2026-12-04T10:00:00Z',
        cards: { code: 'ABCDEFGH' },
      },
    ];
    const leads = await listCardLeads('rep-1');
    expect(leads).toEqual([expect.objectContaining({ id: ID, cardCode: 'ABCDEFGH' })]);
    expect(state.calls).toContain('card_leads.eq(user_id,rep-1)');
    expect(state.calls).toContain('card_leads.order(created_at,[object Object])');
  });

  it('hides a lead whose session has a pending removal, and shows it again once restored', async () => {
    const lead = (id: string, erasure: string | null) => ({
      id,
      name: 'Tom',
      email: `${id}@x.co`,
      phone: null,
      company: null,
      note: null,
      card_unverified: false,
      created_at: '2026-12-04T10:00:00Z',
      cards: { code: 'ABCDEFGH' },
      sessions: { erasure_requested_at: erasure },
    });
    state.rows = [lead('pending', '2026-12-08T10:00:00Z'), lead('live', null)];
    expect((await listCardLeads('rep-1')).map((l) => l.id)).toEqual(['live']);
    state.rows = [lead('restored', null), { ...lead('unlinked', null), sessions: null }];
    expect((await listCardLeads('rep-1')).map((l) => l.id)).toEqual(['restored', 'unlinked']);
  });

  it('deletes only inside the owner’s scope', async () => {
    state.deleted = [{ id: ID }];
    expect(await deleteCardLead('rep-1', ID)).toBe(true);
    expect(state.calls).toEqual(
      expect.arrayContaining([`card_leads.eq(id,${ID})`, 'card_leads.eq(user_id,rep-1)']),
    );
  });

  it('is a 404 when the lead belongs to someone else (nothing matched), or the id is not a uuid', async () => {
    state.deleted = [];
    expect((await del(ID)).status).toBe(404);
    expect((await del('not-a-uuid')).status).toBe(404);
    expect(state.calls.filter((c) => c.includes('.delete('))).toHaveLength(1);
  });

  it('answers ok when the owner deletes their own lead, and 401 when signed out', async () => {
    state.deleted = [{ id: ID }];
    expect((await del(ID)).status).toBe(200);
    state.rep = null;
    expect((await del(ID)).status).toBe(401);
  });
});

it('keeps separate contacts visible during source removal', async () => {
  state.rows = [{ id: ID, sessions: null, source: { erasure_requested_at: '2026-12-24' } }];
  expect(await listCardLeads('rep-1')).toHaveLength(1);
});
