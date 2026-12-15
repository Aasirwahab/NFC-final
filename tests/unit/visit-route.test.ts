import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/landing/[code]/visit/route';

const state = vi.hoisted(() => ({
  jar: {} as Record<string, string>,
  set: vi.fn(),
  claimed: false,
  screenQr: false,
  rep: null as { userId: string } | null,
  session: {} as Record<string, unknown>,
  update: vi.fn(),
}));

vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://app.example/' } }));
vi.mock('@/lib/landing/contact', () => ({
  contactToken: () => 'c'.repeat(64),
  contactTokenHash: (t?: string) => (t && /^[a-f0-9]{64}$/.test(t) ? 'h'.repeat(64) : null),
  noStore: {},
  prospectVisitAccess: async () => ({
    code: 'ABCDEFGH',
    rep: state.rep,
    sessionId: 's1',
    screenQr: state.screenQr,
    cookieStore: {
      get: (k: string) => (k in state.jar ? { value: state.jar[k] } : undefined),
      set: state.set,
    },
    db: {
      from: () => {
        let updating = false;
        const q = {
          update: (values: unknown) => ((updating = true), state.update(values), q),
          eq: () => q,
          is: () => q,
          select: () => q,
          maybeSingle: async () =>
            updating
              ? { data: state.claimed ? null : { id: 's1' }, error: null }
              : { data: state.session, error: null },
        };
        return q;
      },
    },
  }),
}));

const HUMAN =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1';
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

const call = (headers: Record<string, string> = {}) =>
  POST(
    new Request('https://app.example/api/landing/ABCDEFGH/visit', {
      method: 'POST',
      headers: { origin: 'https://app.example', 'user-agent': HUMAN, ...headers },
    }),
    { params: Promise.resolve({ code: 'ABCDEFGH' }) },
  );

beforeEach(() => {
  state.jar = {};
  state.claimed = false;
  state.screenQr = false;
  state.rep = null;
  state.session = {
    user_id: 'u1',
    registered_at: hoursAgo(5),
    first_viewed_at: hoursAgo(1),
    prospect_visit_token_hash: null,
  };
  state.set.mockReset();
  state.update.mockReset();
});

it('gives the first browser a private cookie scoped to the card, storing only its hash', async () => {
  expect((await call()).status).toBe(200);
  expect(state.update).toHaveBeenCalledWith({ prospect_visit_token_hash: 'h'.repeat(64) });
  expect(state.set).toHaveBeenCalledWith(
    'prospect_visit',
    'c'.repeat(64),
    expect.objectContaining({
      httpOnly: true,
      secure: true,
      path: '/api/landing/ABCDEFGH',
      maxAge: 60 * 60 * 24 * 365,
    }),
  );
});

it('gives nothing to a later browser once the first has claimed the card', async () => {
  state.session.prospect_visit_token_hash = 'x'.repeat(64);
  await call();
  state.session.prospect_visit_token_hash = null;
  state.claimed = true; // a race lost between the read and the update
  await call();
  expect(state.set).not.toHaveBeenCalled();
});

it('does nothing for a browser that already holds the cookie, or on a Phone Card', async () => {
  state.jar.prospect_visit = 'c'.repeat(64);
  await call();
  state.jar = {};
  state.screenQr = true;
  await call();
  expect(state.update).not.toHaveBeenCalled();
});

it('refuses a request from another origin, or with none, before touching anything', async () => {
  expect((await call({ origin: 'https://evil.example' })).status).toBe(403);
  expect((await call({ origin: 'https://app.example.evil.example' })).status).toBe(403);
  expect((await call({ origin: '' })).status).toBe(403);
  expect(state.update).not.toHaveBeenCalled();
});

it.each([
  'curl/8.4.0',
  'Slackbot-LinkExpanding 1.0',
  'Mozilla/5.0 (compatible; Googlebot/2.1)',
  '',
])('never issues a token to a non-human agent (%s)', async (agent) => {
  const res = await call({ 'user-agent': agent });
  expect(res.status).toBe(200);
  expect(state.update).not.toHaveBeenCalled();
  expect(state.set).not.toHaveBeenCalled();
});

it('never issues a token to a signed-in rep or staff browser', async () => {
  state.rep = { userId: 'someone' };
  expect((await call()).status).toBe(200);
  expect(state.update).not.toHaveBeenCalled();
  expect(state.set).not.toHaveBeenCalled();
});

it('issues only within 72 hours of the first prospect view', async () => {
  state.session.first_viewed_at = hoursAgo(73);
  await call();
  expect(state.update).not.toHaveBeenCalled();
  state.session.first_viewed_at = hoursAgo(71);
  await call();
  expect(state.update).toHaveBeenCalledTimes(1);
});

it('counts the window from registration when nobody has viewed the card yet', async () => {
  state.session.first_viewed_at = null;
  state.session.registered_at = hoursAgo(100);
  await call();
  expect(state.update).not.toHaveBeenCalled();
  state.session.registered_at = hoursAgo(10);
  await call();
  expect(state.update).toHaveBeenCalledTimes(1);
});
