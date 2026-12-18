import { beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({
  on: vi.fn(),
  origin: vi.fn(),
  limit: vi.fn(),
  read: vi.fn(),
  rpc: vi.fn(),
  kick: vi.fn(),
  filter: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  withRep: (fn: unknown) => fn,
  readJson: (r: Request) => r.json(),
  fail: (error: string, status: number) => Response.json({ error }, { status }),
  json: Response.json.bind(Response),
}));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: m.on }));
vi.mock('@/lib/security/origin', () => ({ sameOrigin: m.origin }));
vi.mock('@/lib/security/rate-limit', () => ({ checkRateLimit: m.limit }));
vi.mock('next/server', () => ({ after: (f: () => void) => f() }));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: m.kick }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => {
    const q = {
      select: () => q,
      eq: (...args: unknown[]) => {
        m.filter(...args);
        return q;
      },
      is: (...args: unknown[]) => {
        m.filter(...args);
        return q;
      },
      maybeSingle: m.read,
    };
    return { from: () => q, rpc: m.rpc };
  },
}));
import { POST } from '@/app/api/sessions/[id]/profile/retry/route';
const expected = 'https://www.linkedin.com/in/test-user';
const id = 'be94919d-72d0-42a5-a6d7-79124dc4ddff';
function run(url = expected) {
  const handler = POST as unknown as (
    rep: { userId: string },
    request: Request,
    ctx: { params: Promise<{ id: string }> },
  ) => Promise<Response>;
  return handler(
    { userId: 'owner' },
    new Request('https://example.org', { method: 'POST', body: JSON.stringify({ expected: url }) }),
    { params: Promise.resolve({ id }) },
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  m.origin.mockReturnValue(true);
  m.on.mockReturnValue(true);
  m.limit.mockResolvedValue({ allowed: true });
  m.read.mockResolvedValue({ data: { linkedin_url: expected + '/' } });
  m.rpc.mockResolvedValue({ data: true });
});
it('checks same origin, feature and limits before reading a profile', async () => {
  m.origin.mockReturnValueOnce(false);
  expect((await run()).status).toBe(403);
  m.on.mockReturnValueOnce(false);
  expect((await run()).status).toBe(503);
  m.limit.mockResolvedValueOnce({ allowed: false });
  expect((await run()).status).toBe(429);
  expect(m.read).not.toHaveBeenCalled();
});
it('rejects missing and changed records without sending a job', async () => {
  m.read.mockResolvedValueOnce({ data: null });
  expect((await run()).status).toBe(404);
  expect((await run(expected + '2')).status).toBe(409);
  expect(m.rpc).not.toHaveBeenCalled();
});
it('never kicks on rejected retry or unavailable database', async () => {
  m.rpc.mockResolvedValueOnce({ data: false });
  expect((await run()).status).toBe(409);
  m.rpc.mockResolvedValueOnce({ error: {} });
  expect((await run()).status).toBe(503);
  expect(m.kick).not.toHaveBeenCalled();
});
it('uses only current active owned non-erased sessions and their saved URL', async () => {
  expect((await run()).status).toBe(202);
  for (const filter of [
    ['status', 'active'],
    ['erasure_requested_at', null],
    ['user_id', 'owner'],
    ['id', id],
  ])
    expect(m.filter).toHaveBeenCalledWith(...filter);
  expect(m.rpc).toHaveBeenCalledWith('retry_profile_fetch', {
    p_user_id: 'owner',
    p_session_id: id,
    p_url: expected,
  });
  expect(m.kick).toHaveBeenCalledOnce();
});
