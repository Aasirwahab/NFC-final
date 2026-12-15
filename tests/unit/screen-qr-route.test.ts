import { NextRequest } from 'next/server';
import { screenCookieName, screenSessionId } from '@/lib/cards/screen-access';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST as issue } from '@/app/api/cards/screen/route';
import { DELETE, GET as poll } from '@/app/api/cards/screen/[code]/route';
import { GET as scan } from '@/app/c/[code]/scan/route';

const state = vi.hoisted(() => ({
  rep: null as { userId: string; confirmedEmail: string } | null,
  approved: true,
  card: {
    id: 'card-1',
    code: 'ABCDEFGH',
    status: 'available',
    screen_issued_at: '2026-12-04T12:00:00.000Z',
    user_id: 'rep-1',
  },
  session: null as { id: string; user_id: string; status: string; card_id: string } | null,
  bind: vi.fn(),
  profile: { full_name: 'Sam' } as Record<string, unknown>,
}));

vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => state.approved }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => state.rep }));
vi.mock('@/lib/env', () => ({
  env: { NEXT_PUBLIC_APP_URL: 'https://app.example' },
}));
vi.mock('@/lib/security/rate-limit', () => ({
  clientIp: () => '127.0.0.1',
  checkRateLimit: async (name: string) => ({ allowed: name !== 'landingMiss', degraded: true }),
}));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: state.bind,
    from: (table: string) => {
      let row: Record<string, unknown> | null =
        table === 'cards' ? state.card : table === 'profiles' ? state.profile : state.session;
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => {
          if (table !== 'profiles' && row?.[key] !== value) row = null;
          return query;
        },
        not: () => query,
        maybeSingle: async () => ({ data: row, error: null }),
        update: (patch: object) =>
          Object.assign(query, {
            then: (resolve: (v: unknown) => void) => {
              if (row) Object.assign(row, patch);
              resolve({ data: row ? [{ id: 'x' }] : [], error: null });
            },
          }),
      };
      return query;
    },
  }),
}));

const origin = 'https://app.example';
const context = { params: Promise.resolve({ code: state.card.code }) };
const statusRequest = new Request(origin + '/api/cards/screen/ABCDEFGH');
const scanRequest = (headers: Record<string, string> = {}, query = '') =>
  new NextRequest(origin + '/c/ABCDEFGH/scan' + query, {
    headers: { 'user-agent': 'Mozilla/5.0 iPhone', ...headers },
  });
const issueRequest = () =>
  new Request(origin + '/api/cards/screen', { method: 'POST', body: '{}' });

beforeEach(() => {
  vi.useFakeTimers();
  state.profile = { full_name: 'Sam' };
  vi.setSystemTime(new Date(state.card.screen_issued_at));
  state.rep = { userId: 'rep-1', confirmedEmail: 'rep@example.com' };
  state.approved = true;
  state.card.status = 'available';
  state.session = null;
  state.bind.mockReset();
});
afterEach(() => vi.useRealTimers());

it('requires an approved rep to issue, poll or close a Phone Card', async () => {
  state.approved = false;
  expect((await issue(issueRequest())).status).toBe(403);
  expect((await poll(statusRequest, context)).status).toBe(403);
  expect((await DELETE(statusRequest, context)).status).toBe(403);
  expect(state.bind).not.toHaveBeenCalled();
});

it('encodes the scan URL with a five-minute display window', async () => {
  state.bind.mockImplementation((_name, args: { p_code: string }) => ({
    maybeSingle: async () => ({
      data: { code: args.p_code, screen_issued_at: state.card.screen_issued_at },
      error: null,
    }),
  }));
  const response = await issue(issueRequest());
  expect(response.status).toBe(200);
  const qr = await response.json();
  expect(qr.url).toBe(origin + '/c/' + qr.code + '/scan');
  expect(qr.expiresAt).toBe('2026-12-04T12:05:00.000Z');
  expect(qr.svg).toContain('<svg');
});

it('reports the binding only to the owner even after the display expires', async () => {
  state.card.status = 'assigned';
  state.session = { id: 'session-1', user_id: 'rep-1', status: 'active', card_id: 'card-1' };
  vi.setSystemTime(new Date('2026-12-04T12:06:00.000Z'));
  expect(await (await poll(statusRequest, context)).json()).toEqual({
    status: 'scanned',
    sessionId: 'session-1',
  });
  state.rep = { userId: 'rep-2', confirmedEmail: 'other@example.com' };
  expect((await poll(statusRequest, context)).status).toBe(404);
});

it('retires the owner’s unclaimed code on close, and only that code', async () => {
  state.rep = { userId: 'rep-2', confirmedEmail: 'other@example.com' };
  await DELETE(statusRequest, context);
  expect(state.card.status).toBe('available');

  state.rep = { userId: 'rep-1', confirmedEmail: 'rep@example.com' };
  expect((await DELETE(statusRequest, context)).ok).toBe(true);
  expect(await (await poll(statusRequest, context)).json()).toEqual({ status: 'expired' });
  state.rep = null;
  const next = await scan(scanRequest(), context);
  expect(next.headers.has('set-cookie')).toBe(false);
  expect(state.bind).not.toHaveBeenCalled();
});

it('retains the winning proof across retries and concurrent opens in the same browser', async () => {
  state.rep = null;
  const first = await scan(scanRequest(), context);
  const second = await scan(scanRequest(), context);
  expect(state.bind).not.toHaveBeenCalled();

  const firstUrl = new URL(first.headers.get('location')!);
  const secondUrl = new URL(second.headers.get('location')!);
  const firstId = firstUrl.searchParams.get('bind')!;
  const secondId = secondUrl.searchParams.get('bind')!;
  const firstName = screenCookieName(state.card.code, firstId);
  const secondName = screenCookieName(state.card.code, secondId);
  const firstProof = first.cookies.get(firstName)!.value;
  const secondProof = second.cookies.get(secondName)!.value;
  expect(firstUrl.pathname).toBe('/c/ABCDEFGH/scan');
  expect(first.headers.get('set-cookie')).toMatch(
    /phone_card_ABCDEFGH_[^=]+=[a-f0-9]{64}.*HttpOnly/i,
  );
  expect(firstId).toBe(screenSessionId(state.card.code, firstProof));
  expect(secondId).not.toBe(firstId);

  const cookies = `${firstName}=${firstProof}; ${secondName}=${secondProof}`;
  const winning = scanRequest({ cookie: cookies }, firstUrl.search);
  const losing = scanRequest({ cookie: cookies }, secondUrl.search);
  state.bind
    .mockResolvedValueOnce({ data: { id: firstId }, error: null })
    .mockResolvedValueOnce({ data: null, error: { message: 'card_already_assigned' } });
  expect((await scan(winning, context)).headers.get('location')).toBe(
    origin + '/c/ABCDEFGH?src=qr',
  );
  // The losing attempt clears only its own leftover cookie.
  const lost = (await scan(losing, context)).headers.get('set-cookie') ?? '';
  expect(lost).toContain(`${secondName}=;`);
  expect(lost).not.toContain(firstName);
  expect(state.bind.mock.calls[0]![1].p_session_id).toBe(firstId);
  expect(state.bind.mock.calls[1]![1].p_session_id).toBe(secondId);

  state.card.status = 'assigned';
  expect((await scan(winning, context)).headers.get('location')).toBe(
    origin + '/c/ABCDEFGH?src=qr',
  );
  expect(state.bind).toHaveBeenCalledTimes(2);
});

it('does not bind from preview requests or the owner’s browser', async () => {
  expect((await scan(scanRequest(), context)).headers.has('set-cookie')).toBe(false);
  state.rep = null;
  expect((await scan(scanRequest({ 'sec-purpose': 'prefetch' }), context)).status).toBe(404);
  expect(state.bind).not.toHaveBeenCalled();
});

it('never voids a card that was already bound', async () => {
  state.card.status = 'assigned';
  expect((await DELETE(statusRequest, context)).ok).toBe(true);
  expect(state.card.status).toBe('assigned');
});

it('reports closed:false instead of voiding when the scan already bound the card', async () => {
  state.card.status = 'assigned';
  expect(await (await DELETE(statusRequest, context)).json()).toEqual({ closed: false });
  state.card.status = 'available';
  expect(await (await DELETE(statusRequest, context)).json()).toEqual({ closed: true });
});

it('serves a valid code even when the IP has used up its miss allowance', async () => {
  state.rep = null;
  const response = await scan(scanRequest(), context);
  expect(response.status).toBe(307);
});

it('reports profile gaps as booleans only, judged like the public page', async () => {
  state.bind.mockImplementation((_name, args: { p_code: string }) => ({
    maybeSingle: async () => ({
      data: { code: args.p_code, screen_issued_at: state.card.screen_issued_at },
      error: null,
    }),
  }));
  // A stored phone the rep has switched off is not a way to reach them.
  state.profile = {
    full_name: 'Sam',
    title: 'AE',
    photo_url: 'https://example.test/p.jpg',
    phone: '+447700900123',
    followup_prefs: { phone_off: true },
    contact_email: null,
    booking_url: 'not a url',
  };
  const qr = await (await issue(issueRequest())).json();
  expect(qr.gaps).toEqual({ photo: false, title: false, contact: true });
  const raw = JSON.stringify(qr);
  expect(raw).not.toContain('+447700900123');
  expect(raw).not.toContain('example.test/p.jpg');

  state.profile = { ...state.profile, contact_email: 'sam@example.test' };
  expect((await (await issue(issueRequest())).json()).gaps.contact).toBe(false);
});
