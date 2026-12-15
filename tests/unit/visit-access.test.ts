import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  resolved: {} as Record<string, unknown>,
  rep: null as { userId: string } | null,
  staff: null as unknown,
  jar: {} as Record<string, string>,
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (k: string) => (k in state.jar ? { value: state.jar[k] } : undefined),
  }),
}));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: () => undefined,
}));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/alert', () => ({ alert: () => undefined }));
vi.mock('@/lib/cards/screen-access', () => ({ screenCookieName: () => 'x' }));
vi.mock('@/lib/auth/staff', () => ({ getStaff: async () => state.staff }));
vi.mock('@/lib/db/landing', () => ({ resolveGate: async () => state.resolved }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => state.rep }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({}) }));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: () => false }));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: async () => undefined }));
vi.mock('@/lib/security/rate-limit', () => ({
  clientIp: () => '1.1.1.1',
  checkRateLimit: async () => ({ allowed: true }),
}));

import {
  prospectContactAccess,
  prospectVisitAccess,
  queueContactAlert,
} from '@/lib/landing/contact';

const prospect = (held: boolean) => ({
  audience: 'prospect',
  held,
  session: { id: 's1', user_id: 'u1' },
});

beforeEach(() => {
  state.rep = null;
  state.staff = null;
  state.jar = {};
});

it('a held page still gets a removal token route; the form routes stay shut', async () => {
  state.resolved = prospect(true);
  const visit = await prospectVisitAccess('ABCDEFGH');
  expect(visit).toMatchObject({ sessionId: 's1', screenQr: false });
  const form = await prospectContactAccess('ABCDEFGH');
  expect((form as Response).status).toBe(409);
});

it('a registered physical session on the portfolio page (no details yet) is covered too', async () => {
  state.resolved = { audience: 'owner', sessionId: 's2', ownerId: 'u1', unverified: false };
  expect(await prospectVisitAccess('ABCDEFGH')).toMatchObject({ sessionId: 's2' });
});

it('a card with no registered session, or an unchecked sticker, is a plain miss', async () => {
  state.resolved = { audience: 'owner', sessionId: null, ownerId: 'u1', unverified: true };
  expect(((await prospectVisitAccess('ABCDEFGH')) as Response).status).toBe(404);
  state.resolved = { audience: 'missing' };
  expect(((await prospectVisitAccess('ABCDEFGH')) as Response).status).toBe(404);
});

it("the owner's own device is refused, and a signed-in rep is handed back for the route to refuse", async () => {
  state.resolved = prospect(false);
  const { REP_DEVICE_COOKIE } = await import('@/lib/domain/audience');
  state.jar = { [REP_DEVICE_COOKIE]: 'u1' };
  expect(((await prospectVisitAccess('ABCDEFGH')) as Response).status).toBe(403);
  state.jar = {};
  state.rep = { userId: 'other' };
  expect(await prospectVisitAccess('ABCDEFGH')).toMatchObject({ rep: { userId: 'other' } });
});

it('logs email_skipped, and queues nothing, when email is not configured', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  await queueContactAlert('s1', 'u1');
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"email_skipped"'));
  log.mockRestore();
});
