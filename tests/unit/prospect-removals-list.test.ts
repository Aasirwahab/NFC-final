import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'gte', 'order', 'limit']) q[m] = () => q;
      q.throwOnError = async () => ({ data: state.rows });
      return q;
    },
  }),
}));

import { listProspectRemovals } from '@/lib/db/removals';

it('offers Restore only for a pending notice still tied to its active session', async () => {
  const recent = new Date(Date.now() - 3_600_000).toISOString();
  const row = (id: string, session_id: string | null, status: string | null) => ({
    id,
    removed_at: recent,
    status: 'pending',
    session_id,
    events: null,
    sessions: status ? { status } : null,
  });
  state.rows = [
    row('linked', 's1', 'active'),
    row('stranded', null, null),
    row('voided', 's2', 'voided'),
  ];
  const notices = await listProspectRemovals('u1');
  expect(notices.map((n) => [n.id, n.restorable])).toEqual([
    ['linked', true],
    ['stranded', false],
    ['voided', false],
  ]);
});
