import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  filters: [] as [string, string, unknown][],
  rpcError: 'card_already_assigned',
}));

vi.mock('@/lib/api', () => ({
  withRep:
    (handler: (rep: { userId: string }, request: Request) => Promise<Response>) =>
    (request: Request) =>
      handler({ userId: 'rep-1' }, request),
  readJson: (request: Request) => request.json(),
  json: (data: unknown) => Response.json(data),
  fail: (error: string, status: number, extra?: object) =>
    Response.json({ error, ...extra }, { status }),
}));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: async () => ({ data: null, error: { message: m.rpcError } }),
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'is']) {
        q[method] = (...args: unknown[]) => {
          m.filters.push([table, method, args]);
          return q;
        };
      }
      q.maybeSingle = async () => ({
        data: table === 'cards' ? { id: 'card-1' } : null,
        error: null,
      });
      return q;
    },
  }),
}));

import { POST as register } from '@/app/api/sessions/register/route';
import { POST as tapRegister } from '@/app/api/sessions/tap-register/route';

beforeEach(() => {
  m.filters = [];
});

const body = {
  session_id: crypto.randomUUID(),
  code: 'ABCDEFGH',
  event_id: crypto.randomUUID(),
  registered_by: 'rep',
};
const post = (handler: typeof register) =>
  handler(new Request('http://t/x', { method: 'POST', body: JSON.stringify(body) }) as never);

it.each([
  ['register', register],
  ['tap-register', tapRegister],
])('%s: the 409 fallback never reads a session pending removal', async (_name, handler) => {
  const response = await post(handler);
  expect(response.status).toBe(409);
  const sessionFilters = m.filters.filter(([t]) => t === 'sessions');
  expect(sessionFilters).toContainEqual(['sessions', 'is', ['erasure_requested_at', null]]);
});
