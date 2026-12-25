import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isHeld, isUnverifiedSticker } from '@/lib/domain/render-state';

/**
 * Every prospect-facing route must apply the page's own gate (T-008, T-009): a written
 * but unverified sticker, a session without details and a page held for review never
 * serve the rep's contact, chat, click counts or status; a ready page still does.
 */

type Scenario = {
  card: Record<string, unknown> | null;
  session: Record<string, unknown> | null;
  profile: Record<string, unknown> | null;
};

const state = vi.hoisted(() => ({
  card: null as Record<string, unknown> | null,
  session: null as Record<string, unknown> | null,
  profile: null as Record<string, unknown> | null,
  bookings: [] as { status: string }[],
  rpc: vi.fn(),
  rightMoment: false,
  repId: null as string | null,
  repDevice: undefined as string | undefined,
  userAgent: 'Mozilla/5.0 iPhone',
  rateAllowed: true,
  claimOnce: vi.fn(),
  inserts: [] as { table: string; row: unknown }[],
  generateText: vi.fn(),
  sendEmail: vi.fn(),
  website: null as string | null,
  screenCookie: undefined as string | undefined,
  answersCookie: undefined as string | undefined,
  nullChecks: [] as string[],
  queried: [] as string[],
}));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: state.generateText,
}));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: () => {},
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'user-agent': state.userAgent }),
  cookies: async () => ({
    get: (name: string) =>
      name.startsWith('phone_card_ABCDEFGH_')
        ? { value: state.screenCookie }
        : name === 'prospect_answers' && state.answersCookie
          ? { value: state.answersCookie }
          : name === 'taplead_rep_device' && state.repDevice
            ? { value: state.repDevice }
            : undefined,
  }),
}));
vi.mock('@/lib/ai/models', () => ({
  modelFor: () => ({ model: 'test' }),
  enrichmentDisabled: () => false,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock('@/lib/db/server', () => ({
  getRep: async () => (state.repId ? { userId: state.repId } : null),
}));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: () => true, sendEmail: state.sendEmail }));
vi.mock('@/lib/env', () => ({
  env: {
    CHAT_ENABLED: true,
    get RIGHT_MOMENT_ENABLED() {
      return state.rightMoment;
    },
    NEXT_PUBLIC_APP_URL: 'https://app.example',
  },
}));
vi.mock('@/lib/security/once', () => ({ claimOnce: state.claimOnce }));
vi.mock('@/lib/alert', () => ({ alert: () => {} }));
vi.mock('@/lib/security/rate-limit', () => ({
  checkDailyBudget: async () => ({ allowed: true, degraded: false, remaining: 299, retryAfter: 0 }),
  readStrikes: async () => 0,
  addStrike: async () => 0,
  clientIp: () => '127.0.0.1',
  checkRateLimit: async () => ({ allowed: state.rateAllowed }),
}));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: state.rpc,
    from: (table: string) => {
      state.queried.push(table);
      const data =
        table === 'cards'
          ? state.card
          : table === 'sessions'
            ? state.session
            : table === 'profiles'
              ? state.profile
              : table === 'business_profiles'
                ? { company_name: 'TMA', website: state.website }
                : null;
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'limit', 'gte']) q[m] = () => q;
      if (table === 'bookings') {
        let bookings = state.bookings;
        q.in = (_column: string, statuses: string[]) => {
          bookings = bookings.filter(({ status }) => statuses.includes(status));
          return q;
        };
        q.limit = async (count: number) => ({ data: bookings.slice(0, count), error: null });
      }
      q.maybeSingle = async () => ({ data, error: null });
      q.is = (column: string, value: unknown) => {
        if (value === null) state.nullChecks.push(`${table}.${column}`);
        return q;
      };
      q.then = (resolve: (value: unknown) => void) =>
        resolve({
          data:
            table === 'playbook_entries'
              ? [
                  {
                    problem: 'Delivery delays',
                    headline: 'Faster deliveries',
                    checks: [],
                    resource_url: null,
                    is_default: false,
                  },
                ]
              : null,
          error: null,
          count: 0,
        });
      q.update = () => q;
      // card_leads delete (the share form's leads): nothing to remove here.
      q.delete = () => ({
        eq: () => ({ eq: () => ({ select: async () => ({ data: [], error: null }) }) }),
      });
      q.insert = async (row: unknown) => {
        state.inserts.push({ table, row });
        return { error: null };
      };
      return q;
    },
  }),
}));

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProspectView } from '@/app/c/[code]/prospect-view';
import { screenSessionId } from '@/lib/cards/screen-access';
import { contactForCode, pageGate, repliesOpen, resolveCode, resolveGate } from '@/lib/db/landing';
import { POST as chat } from '@/app/api/chat/route';
import { GET as status } from '@/app/api/landing/[code]/status/route';
import { POST as email } from '@/app/api/landing/[code]/email/route';
import { POST as remove } from '@/app/api/landing/[code]/remove/route';
import { POST as bookingOpened } from '@/app/api/landing/[code]/booking-opened/route';
import { POST as pageReturned } from '@/app/api/landing/[code]/page-returned/route';
import { POST as exampleOpened } from '@/app/api/landing/[code]/example-opened/route';
import { POST as linkedinOpened } from '@/app/api/landing/[code]/linkedin-opened/route';
import { GET as contact } from '@/app/c/[code]/contact/route';

const CODE = 'ABCDEFGH';
const params = { params: Promise.resolve({ code: CODE }) };

const baseCard = {
  id: 'card-1',
  user_id: '22222222-2222-4222-8222-222222222222',
  status: 'registered',
  written_at: '2026-12-01T09:00:00Z',
  verified_at: '2026-12-01T09:05:00Z',
};
const baseSession = {
  id: '11111111-1111-4111-8111-111111111111',
  user_id: '22222222-2222-4222-8222-222222222222',
  event_id: null,
  details_completed_at: '2026-12-01T10:00:00Z',
  prospect_name: 'Tom' as string | null,
  prospect_company: 'BuildRite' as string | null,
  problems: ['Delivery delays'],
  custom_problems: null as string | null,
  enrichment_status: 'completed',
  generated_pitch: 'Hello Tom.',
  rep_pitch: null,
  details_revision: 2,
  pitch_approved_revision: null,
  first_viewed_at: null,
  chat_response_count: 0,
  prospect_answer_token_hash: createHash('sha256').update('c'.repeat(64)).digest('hex'),
};
const baseProfile = {
  full_name: 'Zaid H',
  title: null,
  phone: null,
  contact_email: 'z@x.example',
  linkedin_url: null,
  review_before_live: false,
};

const scenarios: Record<string, Scenario> = {
  ready: { card: baseCard, session: baseSession, profile: baseProfile },
  unverified: {
    card: { ...baseCard, status: 'available', verified_at: null },
    session: baseSession,
    profile: baseProfile,
  },
  'no details': {
    card: baseCard,
    session: { ...baseSession, details_completed_at: null },
    profile: baseProfile,
  },
  held: {
    card: baseCard,
    session: baseSession,
    profile: { ...baseProfile, review_before_live: true },
  },
};
const set = (name: keyof typeof scenarios) => Object.assign(state, scenarios[name]);

const post = (path: string, body?: unknown) =>
  new Request(`https://example.com${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://app.example' },
    body: body ? JSON.stringify(body) : undefined,
  });
const ask = () => chat(post('/api/chat', { code: CODE, message: 'How long does setup take?' }));

beforeEach(() => {
  vi.clearAllMocks();
  state.inserts = [];
  state.rightMoment = false;
  state.repId = null;
  state.repDevice = undefined;
  state.userAgent = 'Mozilla/5.0 iPhone';
  state.rateAllowed = true;
  state.claimOnce.mockResolvedValue(true);
  state.bookings = [];
  state.screenCookie = undefined;
  state.answersCookie = undefined;
  state.generateText.mockResolvedValue({
    output: { outcome: 'answered', reply: 'Zaid can tell you more.', action: null },
  });
  state.rpc.mockImplementation(async (name: string) => {
    if (name === 'claim_chat_response') return { data: 1, error: null };
    if (name === 'enrichment_snapshot')
      return {
        data: {
          session: {
            id: '11111111-1111-4111-8111-111111111111',
            user_id: '22222222-2222-4222-8222-222222222222',
            status: 'active',
            details_revision: 2,
          },
          rep: { full_name: 'Zaid H', booking_url: null },
          knowledge: [],
        },
        error: null,
      };
    return { data: null, error: null };
  });
  state.sendEmail.mockResolvedValue('sent');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('shared predicates', () => {
  it('flags only a written, unverified, available sticker', () => {
    expect(isUnverifiedSticker(scenarios.unverified!.card as never)).toBe(true);
    expect(isUnverifiedSticker(baseCard)).toBe(false);
    expect(isUnverifiedSticker(null)).toBe(false);
  });
  it('lets the rep’s own pitch through a hold', () => {
    const s = {
      enrichment_status: 'completed',
      details_revision: 2,
      pitch_approved_revision: null,
    };
    expect(isHeld(true, s)).toBe(true);
    expect(isHeld(true, { ...s, rep_pitch: 'Mine' })).toBe(false);
    expect(isHeld(true, { ...s, pitch_approved_revision: 2 })).toBe(false);
    expect(isHeld(false, s)).toBe(false);
  });
});

describe('pageGate classifies exactly as the page does', () => {
  it.each([
    ['ready', 'ready'],
    ['unverified', 'unverified'],
    ['no details', 'no_details'],
    ['held', 'held'],
  ])('%s -> %s', async (name, kind) => {
    set(name);
    expect((await pageGate(CODE)).kind).toBe(kind);
  });
});

describe('T-008 /c/[code]/contact', () => {
  it('serves the owner’s contact for a written-but-unverified card (the portfolio offers Save contact)', async () => {
    set('unverified');
    expect(await contactForCode(CODE)).toMatchObject({ fullName: 'Zaid H', note: null });
    const res = await contact(new Request('https://example.com'), params);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Zaid H');
  });
  it('omits the rep’s number from the saved contact while Phone is off, and keeps it when on', async () => {
    set('ready');
    const phone = '+447700900123';
    const saved = async (prefs: unknown) => {
      state.profile = { ...baseProfile, phone, followup_prefs: prefs };
      return (await contact(new Request('https://example.com'), params)).text();
    };
    // Nothing stored (an existing rep) is Phone off.
    expect(await saved(null)).not.toContain(phone);
    expect(await saved({ v: 1, channels: ['email'], phone_off: true })).not.toContain(phone);
    expect(await saved({ v: 1, channels: ['call', 'email'], phone_off: false })).toContain(phone);
  });
  it.each(['ready', 'held', 'no details'])('still serves the contact when %s', async (name) => {
    set(name);
    const res = await contact(new Request('https://example.com'), params);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Zaid H');
  });
});

describe('prospect reply availability', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  const beforeEvent = {
    details_completed_at: null,
    first_viewed_at: '2026-12-06T12:00:00Z',
    followup_outcome: null,
  };

  it('allows replies on the first view, but closes an incomplete session after 24 hours', () => {
    expect(repliesOpen({ ...beforeEvent, first_viewed_at: null }, {}, now)).toBe(true);
    expect(repliesOpen(beforeEvent, {}, now - 1)).toBe(true);
    expect(repliesOpen(beforeEvent, {}, now)).toBe(false);
    expect(
      repliesOpen({ ...beforeEvent, details_completed_at: '2026-12-06T13:00:00Z' }, {}, now),
    ).toBe(true);
  });

  it.each(['dropped', 'replied'] as const)('closes replies after the rep has %s', (outcome) => {
    expect(repliesOpen({ ...beforeEvent, followup_outcome: outcome }, {}, now - 1)).toBe(false);
  });

  it('closes replies when the booking read fails', () => {
    expect(repliesOpen(beforeEvent, { error: new Error('offline') }, now - 1)).toBe(false);
  });

  it.each(['confirmed', 'rescheduled'])(
    'sees a %s booking after older cancellations',
    async (status) => {
      set('ready');
      state.bookings = [...Array.from({ length: 20 }, () => ({ status: 'cancelled' })), { status }];
      expect(await resolveCode(CODE, null)).toMatchObject({
        audience: 'prospect',
        repliesOpen: false,
      });
    },
  );
});

describe('the rep’s number on the prospect page follows their channels', () => {
  const number = '+447700900123';
  const page = async (prefs: unknown) => {
    set('ready');
    state.profile = { ...baseProfile, phone: number, followup_prefs: prefs };
    const resolved = await resolveCode(CODE, null);
    if (resolved.audience !== 'prospect') throw new Error('expected a prospect page');
    const markup = renderToStaticMarkup(createElement(ProspectView, { resolved }));
    const vcf = await (await contact(new Request('https://example.com'), params)).text();
    return { markup, data: JSON.stringify(resolved), vcf };
  };
  const hasNumber = (text: string) => text.includes('7700900123') || text.includes('7700 900123');

  it('(a) Phone off with WhatsApp on: wa.me link, no tel:, no number in the vcf', async () => {
    const { markup, vcf } = await page({ v: 1, channels: ['whatsapp', 'email'], phone_off: true });
    expect(markup).toContain('wa.me/447700900123');
    expect(markup).not.toContain('tel:');
    expect(hasNumber(vcf)).toBe(false);
  });
  it.each([
    ['Phone off and WhatsApp off', { v: 1, channels: ['email'], phone_off: true }],
    ['only LinkedIn and Email', { v: 1, channels: ['linkedin', 'email'], phone_off: true }],
  ])('(b) %s: the number is nowhere', async (_name, prefs) => {
    const { markup, data, vcf } = await page(prefs);
    for (const text of [markup, data, vcf]) expect(hasNumber(text)).toBe(false);
    expect(markup).not.toContain('tel:');
    expect(markup).not.toContain('wa.me');
  });
  it('with nothing stored (default has WhatsApp, Phone off): wa.me only, no tel:, no vcf number', async () => {
    const { markup, vcf } = await page(null);
    expect(markup).toContain('wa.me/447700900123');
    expect(markup).not.toContain('tel:');
    expect(hasNumber(vcf)).toBe(false);
  });
  it('(c) Phone on: tel: link and the number in the vcf', async () => {
    const { markup, vcf } = await page({ v: 1, channels: ['call', 'email'], phone_off: false });
    expect(markup).toContain('tel:+447700900123');
    expect(markup).not.toContain('wa.me');
    expect(vcf).toContain('TEL;TYPE=CELL:+447700900123');
  });
});

describe('T-028 resolveCode for a written-but-unverified card', () => {
  it('shows the owner’s portfolio, flagged unverified, with no session', async () => {
    set('unverified');
    expect(await resolveCode(CODE, null)).toMatchObject({
      audience: 'owner',
      unverified: true,
      sessionId: null,
      ownerId: baseCard.user_id,
      cardId: 'card-1',
      rep: { fullName: 'Zaid H' },
    });
  });
  it('writes nothing while resolving', async () => {
    set('unverified');
    await resolveCode(CODE, null);
    expect(state.rpc).not.toHaveBeenCalled();
    expect(state.inserts).toEqual([]);
  });
  it('keeps the neutral page for the signed-in owner, and when the owner has no profile', async () => {
    set('unverified');
    expect(await resolveCode(CODE, baseCard.user_id)).toEqual({ audience: 'unavailable' });
    state.profile = null;
    expect(await resolveCode(CODE, null)).toEqual({ audience: 'unavailable' });
  });
  it('still gates chat, status and clicks with pageGate', async () => {
    set('unverified');
    expect((await pageGate(CODE)).kind).toBe('unverified');
  });
});

describe('the vCard website', () => {
  it('is a full https link for a schemeless site, and absent for an unsafe one', async () => {
    set('ready');
    state.website = 'buildrite.co.uk';
    expect((await contactForCode(CODE))?.website).toBe('https://buildrite.co.uk/');
    state.website = 'javascript:alert(1)';
    expect((await contactForCode(CODE))?.website).toBeNull();
    state.website = null;
  });
});

describe('T-009 /api/chat', () => {
  it('refuses an unverified card with no model call and no claim', async () => {
    set('unverified');
    expect((await ask()).status).toBe(404);
    expect(state.generateText).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it('refuses a session without details with no model call and no claim', async () => {
    set('no details');
    expect((await ask()).status).toBe(404);
    expect(state.generateText).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it('refuses a held page (not_ready) with no model call, no claim, no fixed-intent turn', async () => {
    set('held');
    const res = await ask();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'not_ready' });
    // Small talk and booking intents also write a turn; none may happen while held.
    const hi = await chat(post('/api/chat', { code: CODE, message: 'hi' }));
    expect(hi.status).toBe(409);
    expect(state.generateText).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it('answers once the rep has approved the held pitch', async () => {
    set('held');
    state.session = { ...baseSession, pitch_approved_revision: 2 };
    const res = await ask();
    expect(res.status).toBe(200);
    expect(state.generateText).toHaveBeenCalledOnce();
  });
  it('answers a ready page and spends one of the five', async () => {
    set('ready');
    const res = await ask();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reply: 'Zaid can tell you more.', remaining: 4 });
    expect(state.rpc).toHaveBeenCalledWith('claim_chat_response', {
      p_session_id: '11111111-1111-4111-8111-111111111111',
    });
  });
});

describe('status poll', () => {
  const poll = () => status(new Request('https://example.com'), params);
  it('treats an unverified card as a miss', async () => {
    set('unverified');
    expect((await poll()).status).toBe(404);
  });
  it('reports held, then the real status once ready', async () => {
    set('held');
    expect(await (await poll()).json()).toEqual({ status: 'held' });
    set('ready');
    expect(await (await poll()).json()).toEqual({ status: 'completed' });
  });
});

describe('status poll without details', () => {
  it('says the note is being written on a physical card, so the portfolio can swap to the pitch', async () => {
    set('no details');
    const res = await status(new Request('https://example.com'), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'writing' });
    set('ready');
    expect(await (await status(new Request('https://example.com'), params)).json()).toEqual({
      status: 'completed',
    });
  });
  it('holds back a legacy generated pitch when there is no conversation', async () => {
    set('ready');
    state.session = { ...baseSession, problems: [] };
    expect(await (await status(new Request('https://example.com'), params)).json()).toEqual({
      status: 'writing',
    });
  });

  it('treats a typed conversation as ready without a name or company', async () => {
    set('ready');
    state.session = {
      ...baseSession,
      problems: [],
      custom_problems: 'Delivery delays',
      prospect_name: null,
      prospect_company: null,
    };
    expect(await (await status(new Request('https://example.com'), params)).json()).toEqual({
      status: 'completed',
    });
  });

  it('still 404s with no session', async () => {
    set('unverified');
    expect((await status(new Request('https://example.com'), params)).status).toBe(404);
  });
});

describe('email me this page', () => {
  const send = () => {
    state.answersCookie = 'c'.repeat(64);
    state.rpc.mockResolvedValueOnce({ data: { status: 'saved' }, error: null });
    return email(
      post('/x', {
        email: 'tom@example.com',
        consent: true,
        consentVersion: 'offer-copy-2026-12-24',
      }),
      params,
    );
  };
  it.each([
    ['unverified', 404],
    ['no details', 200],
    ['held', 409],
    ['ready', 200],
  ])('%s -> %i', async (name, code) => {
    set(name);
    expect((await send()).status).toBe(code);
    expect(state.sendEmail).toHaveBeenCalledTimes(code === 200 ? 1 : 0);
  });
  it('refuses legacy unconsented email and LinkedIn writes', async () => {
    set('ready');
    const response = await email(
      post('/x', { email: 'tom@example.com', linkedin: 'https://www.linkedin.com/in/tom' }),
      params,
    );
    expect(response.status).toBe(409);
    expect(state.rpc).not.toHaveBeenCalled();
    expect(state.sendEmail).not.toHaveBeenCalled();
  });
});

describe('remove my details', () => {
  beforeEach(() => {
    state.answersCookie = 'c'.repeat(64);
  });
  it('does nothing without the answers cookie, and answers the same', async () => {
    set('ready');
    state.answersCookie = undefined;
    const res = await remove(post('/x'), params);
    expect(await res.json()).toEqual({ ok: true, removed: false });
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it('still deletes a session without details', async () => {
    set('no details');
    await remove(post('/x'), params);
    expect(state.rpc).toHaveBeenCalledWith('prospect_remove_session', {
      p_session_id: '11111111-1111-4111-8111-111111111111',
      p_user_id: '22222222-2222-4222-8222-222222222222',
      p_proof: expect.any(String),
    });
  });
  it('does nothing for an unverified card, and answers the same', async () => {
    set('unverified');
    const res = await remove(post('/x'), params);
    expect(await res.json()).toEqual({ ok: true, removed: false });
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it.each(['ready', 'held'])('still deletes when %s', async (name) => {
    set(name);
    await remove(post('/x'), params);
    expect(state.rpc).toHaveBeenCalledWith('prospect_remove_session', {
      p_session_id: '11111111-1111-4111-8111-111111111111',
      p_user_id: '22222222-2222-4222-8222-222222222222',
      p_proof: expect.any(String),
    });
  });
});

describe('click events (booking, example and LinkedIn)', () => {
  const click = (route: typeof bookingOpened) => route(post('/x'), params);
  it.each(['unverified', 'no details', 'held'])('Book is not recorded when %s', async (name) => {
    set(name);
    expect((await click(bookingOpened)).status).toBe(200);
    expect(state.inserts).toEqual([]);
  });
  it.each(['unverified', 'no details'])('LinkedIn is not recorded when %s', async (name) => {
    set(name);
    await click(linkedinOpened);
    expect(state.inserts).toEqual([]);
  });
  it('records LinkedIn on a held page and all three taps on a ready page', async () => {
    set('held');
    await click(linkedinOpened);
    expect(state.inserts).toHaveLength(1);
    state.inserts = [];
    state.screenCookie = undefined;
    set('ready');
    await click(bookingOpened);
    await click(exampleOpened);
    await click(linkedinOpened);
    expect(state.inserts.map((i) => (i.row as { type: string }).type)).toEqual([
      'booking_opened',
      'example_opened',
      'linkedin_opened',
    ]);
  });
});

describe('Phone Card browser access', () => {
  beforeEach(() => {
    set('ready');
    state.card = { ...baseCard, screen_issued_at: '2026-12-04T12:00:00Z' };
    state.session = { ...baseSession, id: screenSessionId(CODE, 'a'.repeat(64)) };
  });

  it('blocks the brief, contact, status, chat, clicks and removal without the scan credential', async () => {
    expect(await resolveCode(CODE, null)).toEqual({ audience: 'missing', otherBrowser: true });
    expect(await contactForCode(CODE)).toBeNull();
    expect((await status(new Request('https://example.com'), params)).status).toBe(404);
    expect((await ask()).status).toBe(404);
    expect((await email(post('/email', { email: 't@example.com' }), params)).status).toBe(404);
    expect((await bookingOpened(post('/booking-opened'), params)).status).toBe(200);
    expect(state.inserts).toEqual([]);
    await remove(post('/remove'), params);
    expect(state.rpc).not.toHaveBeenCalled();
    expect(state.generateText).not.toHaveBeenCalled();
    expect(state.sendEmail).not.toHaveBeenCalled();
  });

  it('opens the brief only in the browser with the credential for this session', async () => {
    state.screenCookie = 'b'.repeat(64);
    expect(await resolveCode(CODE, null)).toEqual({ audience: 'missing', otherBrowser: true });
    state.screenCookie = 'a'.repeat(64);
    expect(await resolveCode(CODE, null)).toMatchObject({
      audience: 'prospect',
      view: { pitch: 'Hello Tom.' },
    });
    expect((await status(new Request('https://example.com'), params)).status).toBe(200);
  });
});

it('returns portfolio status for a bound Phone Card while the rep adds details', async () => {
  set('no details');
  state.card = { ...baseCard, screen_issued_at: '2026-12-04T12:00:00Z' };
  state.session = { ...state.session, id: screenSessionId(CODE, 'a'.repeat(64)) };
  expect((await status(new Request('https://example.com'), params)).status).toBe(404);
  state.screenCookie = 'a'.repeat(64);
  const res = await status(new Request('https://example.com'), params);
  expect(await res.json()).toEqual({ status: 'portfolio' });
});

it('closes the landing and public routes as soon as the prospect details are hidden', async () => {
  state.card = { ...baseCard, prospect_details_removed: true };
  state.session = baseSession;
  // A stranger with the code cannot tell a removal from a dead card; only the owner is told.
  expect(await resolveCode(CODE, null)).toEqual({ audience: 'missing' });
  expect(await resolveCode(CODE, '99999999-9999-4999-8999-999999999999')).toEqual({
    audience: 'missing',
  });
  expect(await resolveCode(CODE, baseCard.user_id)).toEqual({ audience: 'removed' });
  state.card = baseCard;
  state.session = { ...baseSession, erasure_requested_at: '2026-12-08T10:00:00Z' };
  expect(await resolveCode(CODE, null)).toEqual({ audience: 'missing' });
  state.card = { ...baseCard, prospect_details_removed: true };
  expect(await pageGate(CODE)).toEqual({ kind: 'missing' });
  expect((await status(new Request('https://app.example'), params)).status).toBe(404);
  expect((await contact(new Request('https://app.example'), params)).status).toBe(404);
});

describe('resolveGate: the lightweight gate keeps every audience decision of resolveCode', () => {
  const OTHER = '99999999-9999-4999-8999-999999999999';
  const screen = { screen_issued_at: '2026-12-04T12:00:00Z' };
  const cases: [string, () => void, string | null][] = [
    ['ready', () => set('ready'), null],
    ['held', () => set('held'), null],
    ['no details', () => set('no details'), null],
    ['unverified sticker', () => set('unverified'), null],
    ['no session', () => Object.assign(state, { ...scenarios.ready, session: null }), null],
    ['rep-owned card', () => set('ready'), baseCard.user_id],
    [
      'erasure requested',
      () =>
        Object.assign(state, {
          ...scenarios.ready,
          session: { ...baseSession, erasure_requested_at: '2026-12-08T10:00:00Z' },
        }),
      null,
    ],
    [
      'details removed',
      () =>
        Object.assign(state, {
          ...scenarios.ready,
          card: { ...baseCard, prospect_details_removed: true },
        }),
      null,
    ],
    [
      'details removed (owner)',
      () =>
        Object.assign(state, {
          ...scenarios.ready,
          card: { ...baseCard, prospect_details_removed: true },
        }),
      baseCard.user_id,
    ],
    ['no card', () => Object.assign(state, { ...scenarios.ready, card: null }), OTHER],
    ['no profile', () => Object.assign(state, { ...scenarios.ready, profile: null }), null],
    [
      'phone card, no credential',
      () =>
        Object.assign(state, {
          ...scenarios.ready,
          card: { ...baseCard, ...screen },
          session: { ...baseSession, id: screenSessionId(CODE, 'a'.repeat(64)) },
        }),
      null,
    ],
  ];
  it.each(cases)('%s', async (_name, arrange, repId) => {
    arrange();
    state.screenCookie = undefined;
    state.queried = [];
    const full = await resolveCode(CODE, repId);
    const fullQueries = state.queried.length;
    state.queried = [];
    const gate = await resolveGate(CODE, repId);
    expect(gate.audience).toBe(full.audience);
    expect(gate).toMatchObject(
      Object.fromEntries(
        [
          'held',
          'otherBrowser',
          'expired',
          'screenQr',
          'ownerId',
          'cardId',
          'sessionId',
          'unverified',
        ]
          .filter((k) => k in full)
          .map((k) => [k, (full as Record<string, unknown>)[k]]),
      ),
    );
    if (full.audience === 'prospect' && gate.audience === 'prospect')
      expect(gate.session).toEqual(full.session);
    expect(state.queried.length).toBeLessThanOrEqual(fullQueries);
    expect(state.queried).not.toContain('business_profiles');
    expect(state.queried).not.toContain('events');
    expect(state.queried).not.toContain('bookings');
  });

  it('reads three tables for a ready prospect, not nine', async () => {
    set('ready');
    state.queried = [];
    await resolveGate(CODE, null);
    expect(state.queried).toEqual(['cards', 'sessions', 'profiles']);
  });
});

it('opens a durable page without a QR cookie and gates the same lead for both audiences', async () => {
  set('ready');
  const code = 'F8ABCABCABCABCABCABCABCABCABCABC';
  const context = { params: Promise.resolve({ code }) };
  state.card = { ...baseCard, lead_page: true, lead_page_session_id: baseSession.id };
  state.session = {
    ...baseSession,
    problems: [],
    details_completed_at: null,
    enrichment_status: 'pending',
  };
  expect(await resolveCode(code, null)).toMatchObject({
    audience: 'prospect',
    leadPage: true,
    held: false,
    session: { id: baseSession.id },
  });
  expect(await resolveCode(code, baseCard.user_id)).toMatchObject({
    audience: 'rep',
    leadPage: true,
  });
  expect((await status(new Request('https://app.example'), context)).status).toBe(200);
  expect(await pageGate(code)).toMatchObject({ kind: 'ready', session: { id: baseSession.id } });
  await bookingOpened(post('/booking-opened'), context);
  await exampleOpened(post('/example-opened'), context);
  expect(state.inserts).toContainEqual({
    table: 'session_events',
    row: { session_id: baseSession.id, type: 'example_opened' },
  });
  expect(state.inserts).toContainEqual({
    table: 'session_events',
    row: { session_id: baseSession.id, type: 'booking_opened' },
  });

  state.card = { ...state.card, status: 'voided', lead_page_session_id: null };
  state.session = null;
  expect(await resolveCode(code, null)).toEqual({ audience: 'missing' });
  expect((await status(new Request('https://app.example'), context)).status).toBe(404);
});

describe('right moment signals', () => {
  const human = () =>
    new Request('https://app.example', { method: 'POST', headers: { 'x-page-interaction': '1' } });

  beforeEach(() => {
    set('ready');
    state.profile = { ...baseProfile, booking_url: 'https://calendar.example/meeting' };
    state.rightMoment = true;
  });

  it('keeps the legacy booking route and ignores returns with the switch off', async () => {
    state.rightMoment = false;
    await bookingOpened(post('/booking-opened'), params);
    await pageReturned(human(), params);
    expect(state.inserts).toEqual([
      { table: 'session_events', row: { session_id: baseSession.id, type: 'booking_opened' } },
    ]);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it('ignores direct scanner posts and known bots, and forwards both accepted events', async () => {
    await bookingOpened(post('/booking-opened'), params);
    await pageReturned(post('/page-returned'), params);
    state.userAgent = 'Mozilla/5.0 HeadlessChrome';
    await bookingOpened(human(), params);
    await pageReturned(human(), params);
    expect(state.rpc).not.toHaveBeenCalled();

    state.userAgent = 'Mozilla/5.0 iPhone';
    await bookingOpened(human(), params);
    await pageReturned(human(), params);
    expect(state.rpc.mock.calls).toEqual([
      ['record_right_moment', { p_session_id: baseSession.id, p_type: 'booking_opened' }],
      ['record_right_moment', { p_session_id: baseSession.id, p_type: 'page_returned' }],
    ]);
    expect(state.inserts).toEqual([]);
  });

  it('returns the same answer for rep devices, rep accounts, hidden or erased pages and rate limits', async () => {
    const response = async () => {
      const result = await pageReturned(human(), params);
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ ok: true });
    };
    state.repId = baseSession.user_id;
    await response();
    state.repId = null;
    state.repDevice = baseSession.user_id;
    await response();
    state.repDevice = undefined;
    state.rateAllowed = false;
    await response();
    state.rateAllowed = true;
    set('held');
    await response();
    set('ready');
    state.session = { ...baseSession, erasure_requested_at: '2026-12-01T10:00:00Z' };
    await response();
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it('ignores a booking request when there is no calendar to open', async () => {
    state.profile = baseProfile;
    await bookingOpened(human(), params);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it('forwards booking clicks on both sides of the 30-minute mark from the same IP', async () => {
    await bookingOpened(human(), params);
    state.claimOnce.mockResolvedValue(false); // The repeat falls within the old IP window.
    await bookingOpened(human(), params);
    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.claimOnce).not.toHaveBeenCalled();

    state.rateAllowed = false;
    expect((await bookingOpened(human(), params)).status).toBe(429);
    expect(state.rpc).toHaveBeenCalledTimes(2);

    state.rightMoment = false;
    state.rateAllowed = true;
    await bookingOpened(human(), params);
    expect(state.claimOnce).toHaveBeenCalledWith(`booking-opened:${baseSession.id}:127.0.0.1`, 60);
    expect(state.inserts).toEqual([]);
  });

  it.each([
    ['40001', null, 2],
    ['40001', '40001', 2],
    ['XX000', null, 1],
  ])('retries a right-moment RPC failure %s at most once', async (code, retryCode, calls) => {
    state.rpc.mockResolvedValueOnce({ error: { code, message: 'test error' } });
    if (retryCode)
      state.rpc.mockResolvedValueOnce({ error: { code: retryCode, message: 'test retry error' } });

    expect((await pageReturned(human(), params)).status).toBe(200);
    expect(state.rpc.mock.calls).toEqual(
      Array.from({ length: calls }, () => [
        'record_right_moment',
        { p_session_id: baseSession.id, p_type: 'page_returned' },
      ]),
    );
  });
});
