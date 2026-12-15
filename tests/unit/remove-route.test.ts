import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/landing/[code]/remove/route';
import { screenCookieName, screenSessionId } from '@/lib/cards/screen-access';

const TOKEN = 'a'.repeat(64);
const state = vi.hoisted(() => ({
  jar: {} as Record<string, string>,
  card: {} as Record<string, unknown>,
  session: {} as Record<string, unknown>,
  rpc: vi.fn(),
  deletedRequests: [] as { id: string }[],
  deletedLeads: [] as { id: string }[],
  leadFilters: [] as [string, string][],
  requestHashSeen: null as string | null,
  limitCalls: [] as Array<[string, string]>,
  deleteCookie: vi.fn(),
  events: [] as unknown[],
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (k: string) => (k in state.jar ? { value: state.jar[k] } : undefined),
    delete: state.deleteCookie,
  }),
}));
vi.mock('@/lib/landing/contact', () => ({
  contactTokenHash: (t: string | undefined) =>
    t && /^[a-f0-9]{64}$/.test(t) ? createHash('sha256').update(t).digest('hex') : null,
  prospectAnswerHash: (
    _c: string,
    _s: unknown,
    jar: { get: (k: string) => { value: string } | undefined },
  ) => {
    const v = jar.get('prospect_answers')?.value;
    return v ? createHash('sha256').update(v).digest('hex') : null;
  },
}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://x' } }));
vi.mock('@/lib/security/rate-limit', () => ({
  clientIp: () => '127.0.0.1',
  checkRateLimit: async (name: string, key: string) => {
    state.limitCalls.push([name, key]);
    return { allowed: true };
  },
}));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: async (...args: unknown[]) => (state.rpc(...args), { data: true, error: null }),
    from: (table: string) => {
      let deleting = false;
      const query = {
        select: () =>
          deleting
            ? Promise.resolve({
                data: table === 'card_leads' ? state.deletedLeads : state.deletedRequests,
                error: null,
              })
            : query,
        delete: () => ((deleting = true), query),
        insert: async (row: unknown) => (state.events.push(row), { error: null }),
        eq: (col: string, value: string) => {
          if (col === 'requester_token_hash') state.requestHashSeen = value;
          if (table === 'card_leads') state.leadFilters.push([col, value]);
          return query;
        },
        limit: () => query,
        maybeSingle: async () => ({
          data: table === 'cards' ? state.card : state.session,
          error: null,
        }),
      };
      return query;
    },
  }),
}));

const call = async (origin: string | null = 'https://x') => {
  const res = await POST(
    new Request('https://x/api/landing/ABCDEFGH/remove', {
      method: 'POST',
      headers: origin ? { origin } : {},
    }),
    { params: Promise.resolve({ code: 'ABCDEFGH' }) },
  );
  return [res.status, await res.json()];
};
const hash = createHash('sha256').update(TOKEN).digest('hex');

beforeEach(() => {
  state.jar = {};
  state.deletedRequests = [];
  state.deletedLeads = [];
  state.leadFilters = [];
  state.events = [];
  state.deleteCookie.mockReset();
  state.requestHashSeen = null;
  state.rpc.mockReset();
  state.card = {
    id: 'c1',
    status: 'assigned',
    written_at: '2026-12-04T10:00:00Z',
    verified_at: '2026-12-04T10:01:00Z',
    screen_issued_at: null,
  };
  state.session = { id: 's1', user_id: 'u1', prospect_answer_token_hash: hash };
});

it('does nothing, and says nothing was removed, when only the code is known', async () => {
  expect(await call()).toEqual([200, { ok: true, removed: false }]);
  expect(state.rpc).not.toHaveBeenCalled();
});

it('does nothing for the wrong answers cookie, or when no answers were ever saved', async () => {
  state.jar.prospect_answers = 'b'.repeat(64);
  await call();
  state.jar.prospect_answers = TOKEN;
  state.session = { id: 's1', user_id: 'u1', prospect_answer_token_hash: null };
  await call();
  expect(state.rpc).not.toHaveBeenCalled();
});

it('deletes a physical card record for the browser that submitted details', async () => {
  state.jar.prospect_answers = TOKEN;
  expect(await call()).toEqual([200, { ok: true, removed: true, scope: 'session' }]);
  expect(state.rpc).toHaveBeenCalledWith('prospect_remove_session', {
    p_session_id: 's1',
    p_user_id: 'u1',
    p_proof: 'answers',
  });
});

it('needs the screen cookie for a Phone Card, and the answers cookie is not enough', async () => {
  state.card.screen_issued_at = '2026-12-04T10:00:00Z';
  state.session = {
    id: screenSessionId('ABCDEFGH', TOKEN)!,
    user_id: 'u1',
    prospect_answer_token_hash: hash,
  };
  state.jar.prospect_answers = TOKEN;
  await call();
  expect(state.rpc).not.toHaveBeenCalled();
  state.jar[screenCookieName('ABCDEFGH', state.session.id as string)] = TOKEN;
  await call();
  expect(state.rpc).toHaveBeenCalledTimes(1);
});

it("a request cookie removes only that browser's own request, never the session", async () => {
  // Never submitted details: no answers hash on the session, only a request cookie.
  state.session = { id: 's1', user_id: 'u1', prospect_answer_token_hash: null };
  state.jar.prospect_requests = TOKEN;
  state.deletedRequests = [{ id: 'r1' }];
  expect(await call()).toEqual([200, { ok: true, removed: true, scope: 'request' }]);
  expect(state.requestHashSeen).toBe(hash);
  expect(state.rpc).not.toHaveBeenCalled();
  expect(state.deleteCookie).toHaveBeenCalledWith({
    name: 'prospect_requests',
    path: '/api/landing/ABCDEFGH',
  });
  // And the legacy narrower path, so no cookie residue survives the removal.
  expect(state.deleteCookie).toHaveBeenCalledWith({
    name: 'prospect_requests',
    path: '/api/landing/ABCDEFGH/answers/request',
  });
  expect(state.events).toEqual([{ session_id: 's1', type: 'prospect_removed_request' }]);
});

it('full proof wins over a request cookie: the whole record goes', async () => {
  state.jar.prospect_answers = TOKEN;
  state.jar.prospect_requests = TOKEN;
  state.deletedRequests = [{ id: 'r1' }];
  expect(await call()).toEqual([200, { ok: true, removed: true, scope: 'session' }]);
  expect(state.rpc).toHaveBeenCalledTimes(1);
});

it('does nothing when the request cookie matches no request on this card', async () => {
  state.session = { id: 's1', user_id: 'u1', prospect_answer_token_hash: null };
  state.jar.prospect_requests = TOKEN;
  expect(await call()).toEqual([200, { ok: true, removed: false }]);
  expect(state.rpc).not.toHaveBeenCalled();
  expect(state.events).toEqual([]);
});

it('refuses another origin, or none, before reading anything', async () => {
  state.jar.prospect_answers = TOKEN;
  expect((await call('https://evil.example'))[0]).toBe(403);
  expect((await call(null))[0]).toBe(403);
  expect(state.rpc).not.toHaveBeenCalled();
});

it('schedules removal for the first-visit browser, even if it never submitted or asked anything', async () => {
  state.session = {
    id: 's1',
    user_id: 'u1',
    prospect_answer_token_hash: null,
    prospect_visit_token_hash: hash,
  };
  state.jar.prospect_visit = TOKEN;
  expect(await call()).toEqual([200, { ok: true, removed: true, scope: 'pending' }]);
  expect(state.rpc).toHaveBeenCalledWith('prospect_remove_session', {
    p_session_id: 's1',
    p_user_id: 'u1',
    p_proof: 'first_visit',
  });
});

it('does nothing for a different browser than the first visitor, or when none was recorded', async () => {
  state.session = {
    id: 's1',
    user_id: 'u1',
    prospect_answer_token_hash: null,
    prospect_visit_token_hash: hash,
  };
  state.jar.prospect_visit = 'b'.repeat(64);
  await call();
  state.session = {
    id: 's1',
    user_id: 'u1',
    prospect_answer_token_hash: null,
    prospect_visit_token_hash: null,
  };
  state.jar.prospect_visit = TOKEN;
  await call();
  expect(state.rpc).not.toHaveBeenCalled();
});

it('rate-limits per card and IP (plus a per-card cap), not per IP alone, so a venue Wi-Fi is not shared', async () => {
  state.limitCalls = [];
  await POST(new Request('http://t/x', { method: 'POST', headers: { origin: 'https://x' } }), {
    params: Promise.resolve({ code: 'ABCDEFGH' }),
  });
  expect(state.limitCalls).toEqual([
    ['landingRemove', 'card:ABCDEFGH:ip:127.0.0.1'],
    ['landingRemoveCard', 'card:ABCDEFGH'],
  ]);
});

it('forwards the answers hash with a first-visit removal, so the visitor leads follow the session', async () => {
  state.session = {
    id: 's1',
    user_id: 'u1',
    prospect_answer_token_hash: null,
    prospect_visit_token_hash: hash,
  };
  state.jar.prospect_visit = TOKEN;
  state.jar.prospect_answers = 'c'.repeat(64);
  await call();
  expect(state.rpc).toHaveBeenCalledWith('prospect_remove_session', {
    p_session_id: 's1',
    p_user_id: 'u1',
    p_proof: 'first_visit',
    p_visitor_token_hash: createHash('sha256').update('c'.repeat(64)).digest('hex'),
  });
});

it('removes the leads a browser left through the card form when it holds no session proof', async () => {
  // The share form set the answers cookie, but the session never learned that hash.
  state.session = { id: 's1', user_id: 'u1', prospect_answer_token_hash: null };
  state.jar.prospect_answers = TOKEN;
  state.deletedLeads = [{ id: 'l1' }];
  expect(await call()).toEqual([200, { ok: true, removed: true, scope: 'lead' }]);
  expect(state.leadFilters).toEqual([
    ['card_id', 'c1'],
    ['visitor_token_hash', hash],
  ]);
  expect(state.rpc).not.toHaveBeenCalled();
});
