import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestDb } from './harness';

/**
 * Contact details left on a prospect page, from the real routes to a real database: whose lead
 * it is, what is kept, and what they agreed to. Made-up people only.
 */

type Row = Record<string, unknown>;
const s = vi.hoisted(() => ({
  db: null as unknown as TestDb,
  gate: null as Record<string, unknown> | null,
  jar: {} as Record<string, string>,
  limits: [] as string[],
  denied: '',
  beforeRpc: {} as Record<string, () => Promise<unknown>>,
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (name in s.jar ? { value: s.jar[name] } : undefined),
    set: (name: string, value: string) => void (s.jar[name] = value),
  }),
}));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: () => undefined,
}));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/auth/staff', () => ({ getStaff: async () => null }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => null }));
vi.mock('@/lib/alert', () => ({ alert: () => undefined }));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: async () => undefined }));
const configured = vi.hoisted(() => vi.fn(() => true));
const send = vi.hoisted(() => vi.fn(async () => 'sent'));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: configured, sendEmail: send }));
vi.mock('@/lib/db/landing', () => ({
  resolveGate: async () => s.gate,
  resolveCode: async () => s.gate,
}));
vi.mock('@/lib/security/rate-limit', () => ({
  clientIp: () => '127.0.0.1',
  checkRateLimit: async (name: string) => {
    s.limits.push(name);
    return { allowed: name !== s.denied };
  },
}));
// The few client calls these routes make, run on the test database.
vi.mock('@/lib/db/service', () => {
  const run = async (sql: string, values: unknown[]) => {
    try {
      const { rows } = await s.db.query<Row>(sql, values);
      return { rows, error: null };
    } catch (error) {
      return { rows: [], error: error as Error & { code?: string } };
    }
  };
  const bind = (value: unknown) =>
    value && typeof value === 'object' ? JSON.stringify(value) : value;
  return {
    serviceClient: () => ({
      async rpc(name: string, args: Row) {
        await s.beforeRpc[name]?.();
        const keys = Object.keys(args);
        const { rows, error } = await run(
          `select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(', ')}) as r`,
          keys.map((key) => bind(args[key])),
        );
        return { data: error ? null : rows[0]!.r, error };
      },
      from(table: string) {
        const where: string[] = [];
        const values: unknown[] = [];
        let columns = '*';
        let change = '';
        const q = {
          delete() {
            change = `delete from public.${table}`;
            return q;
          },
          update(row: Row) {
            const sets = Object.entries(row).map(([key, value]) => {
              values.push(bind(value));
              return `${key} = $${values.length}`;
            });
            change = `update public.${table} set ${sets}`;
            return q;
          },
          select(list: string) {
            columns = list;
            if (change.startsWith('delete'))
              return run(
                `${change} where ${where.join(' and ')} returning ${columns}`,
                values,
              ).then(({ rows, error }) => ({ data: rows, error }));
            return q;
          },
          eq: (key: string, value: unknown) => {
            values.push(value);
            where.push(`${key} = $${values.length}`);
            return q;
          },
          gte: async () => ({ count: 0, error: null }),
          is: (key: string) => (where.push(`${key} is null`), q),
          async maybeSingle() {
            const { rows, error } = await run(
              change
                ? `${change} where ${where.join(' and ')} returning ${columns}`
                : `select ${columns} from public.${table} where ${where.join(' and ')}`,
              values,
            );
            return { data: rows[0] ?? null, error };
          },
          async insert(row: Row) {
            const keys = Object.keys(row);
            const { error } = await run(
              `insert into public.${table}(${keys}) values (${keys.map((_, i) => `$${i + 1}`)})`,
              keys.map((key) => bind(row[key])),
            );
            return { error };
          },
        };
        return q;
      },
    }),
  };
});

import { POST as remove } from '@/app/api/landing/[code]/remove/route';
import { POST as emailOffer } from '@/app/api/landing/[code]/email/route';
import { POST as requestReply } from '@/app/api/landing/[code]/answers/request/route';
import { OFFER_CONSENT_VERSION } from '@/lib/landing/capture-view';
import { REQUEST_CONSENT_VERSION } from '@/lib/domain/prospect-requests';
import { createTestDb, seedFixture } from './harness';
import { GET as readForm, POST as form } from '@/app/api/landing/[code]/answers/route';
import { PATCH, POST } from '@/app/api/landing/[code]/answers/quick/route';
import { POST as share } from '@/app/api/landing/[code]/share/route';
import { screenCookieName } from '@/lib/cards/screen-access';
import { DEFAULT_CONTACT_FORM } from '@/lib/domain/contact-form';
import { CAPTURE_CONSENT_VERSION, DETAILS_FORM_CONSENT_VERSION } from '@/lib/landing/capture-view';

const FIRST = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const MIGRATION = '20261224120000_quick_capture.sql';

let userId: string;
let sessionId: string;
let code: string;
let rep: Row;

beforeAll(async () => {
  s.db = await createTestDb();
});
afterAll(async () => {
  await s.db.close();
});
beforeEach(async () => {
  const fixture = await seedFixture(s.db, { cards: 1 });
  userId = fixture.userId;
  code = fixture.codes[0]!;
  sessionId = crypto.randomUUID();
  await s.db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
    sessionId,
    code,
    fixture.eventId,
    userId,
  ]);
  await set({ details_completed_at: new Date().toISOString() });
  rep = {
    fullName: 'Alex Moreno',
    timezone: 'UTC',
    contactForm: {
      ...DEFAULT_CONTACT_FORM,
      fields: { ...DEFAULT_CONTACT_FORM.fields, company: { ask: true, required: false } },
    },
    followupPrefs: { v: 1, channels: ['whatsapp', 'email', 'linkedin'], phone_off: true },
  };
  Object.assign(s, { jar: {}, limits: [], denied: '', beforeRpc: {} });
  onPersonalPage();
});

async function set(row: Row) {
  const keys = Object.keys(row);
  await s.db.query(
    `update public.sessions set ${keys.map((key, i) => `${key} = $${i + 2}`)} where id = $1`,
    [sessionId, ...keys.map((key) => row[key])],
  );
}
const lead = async () =>
  (await s.db.query<Row>('select * from public.sessions where id = $1', [sessionId])).rows[0]!;
const agreed = async () =>
  (
    await s.db.query<{ meta: Row }>(
      `select meta from public.session_events
        where session_id = $1 and type = 'contact_captured' order by occurred_at, id`,
      [sessionId],
    )
  ).rows.map(({ meta }) => meta);
const shared = async () =>
  (
    await s.db.query<Row>(
      `select l.name, l.email, l.session_id, l.source_session_id from public.card_leads l
         join public.cards c on c.id = l.card_id where c.code = $1 order by l.email desc`,
      [code],
    )
  ).rows;

function onPersonalPage(over: Row = {}) {
  s.gate = {
    audience: 'prospect',
    code,
    session: { id: sessionId, user_id: userId, details_revision: 0 },
    held: false,
    rep,
    ...over,
  };
}
const onPortfolio = (over: Row = {}) =>
  void (s.gate = { audience: 'owner', code, sessionId, ownerId: userId, rep, ...over });

const call = async (route: typeof POST, method: string, body: unknown) => {
  const response = await route(
    new Request('https://x.example/api', {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ code }) },
  );
  return { status: response.status, ...((await response.json()) as Row) };
};
const quick = (contact = 'sarah@example.com', over: Row = {}) =>
  call(POST, 'POST', {
    contact,
    consent: true,
    consentVersion: CAPTURE_CONSENT_VERSION,
    ...over,
  });
const more = (body: Row) => call(PATCH, 'PATCH', body);
const details = (contact = 'sarah@example.com', answers: Row = {}) =>
  call(form, 'POST', { contact, answers, consent: true });
const fuller = (name: string, email: string) => call(share, 'POST', { name, email, consent: true });

const saved = { status: 200, saved: true };
const elsewhere = { status: 409, error: 'details_needed' };
const forms = [
  ['the one-field capture', quick],
  ['the details form', details],
] as const;

describe('saving', () => {
  it('puts the contact on the rep’s lead, with proof and one alert', async () => {
    await set({ prospect_email: null });
    expect(await quick('Sarah@Example.com')).toEqual(saved);
    expect(await lead()).toMatchObject({
      prospect_submitted_email: 'sarah@example.com',
      prospect_submitted_phone: null,
      prospect_consent_at: expect.any(Date),
      prospect_answer_token_hash: sha(s.jar.prospect_answers!),
    });
    const { rows } = await s.db.query(
      "select type, user_id from public.jobs where session_id = $1 and type = 'notify_contact'",
      [sessionId],
    );
    expect(rows).toEqual([{ type: 'notify_contact', user_id: userId }]);
  });
  it.each([
    [{ consent: false }, 400],
    [{ contact: 'nope' }, 400],
    [{ contact: '' }, 400],
    [{ extra: 1 }, 400],
    [{ consentVersion: 'old' }, 409],
  ])('refuses %o without saving or spending the card’s quota', async (over, status) => {
    expect((await quick(undefined, over)).status).toBe(status);
    expect((await lead()).prospect_consent_at).toBeNull();
    expect(s.limits).not.toContain('prospectContact');
  });
  it('stops when the card’s quota is gone', async () => {
    s.denied = 'prospectContact';
    expect((await quick()).status).toBe(429);
    expect((await lead()).prospect_consent_at).toBeNull();
  });
  it('is closed on a held page, a removed lead and when the rep switched the form off', async () => {
    onPersonalPage({ held: true });
    expect((await quick()).status).toBe(409);
    onPersonalPage({ rep: { ...rep, contactForm: { ...DEFAULT_CONTACT_FORM, enabled: false } } });
    expect((await quick()).status).toBe(409);
    onPersonalPage();
    await set({ erasure_requested_at: new Date().toISOString() });
    expect((await quick()).status).toBe(404);
    s.gate = { audience: 'missing' };
    expect((await quick()).status).toBe(404);
  });
});

describe('1. whose lead it is', () => {
  for (const [name, post] of forms) {
    describe(`through ${name}`, () => {
      it('takes nothing from someone with a forwarded link, and spends no quota', async () => {
        await set({ prospect_visit_token_hash: sha(FIRST) });
        for (const jar of [{}, { prospect_visit: OTHER }]) {
          s.jar = jar as Record<string, string>;
          expect(await post('mallory@example.com')).toEqual(elsewhere);
        }
        expect(await lead()).toMatchObject({
          prospect_submitted_email: null,
          prospect_answer_token_hash: null,
          prospect_consent_at: null,
        });
        expect(s.jar).not.toHaveProperty('prospect_answers');
        expect(s.limits).not.toContain('prospectContact');
      });
      it('accepts the browser that opened the page first', async () => {
        await set({
          prospect_visit_token_hash: sha(FIRST),
          prospect_email: 'typed-by-rep@example.com',
        });
        s.jar = { prospect_visit: FIRST };
        expect(await post()).toEqual(saved);
        expect(await lead()).toMatchObject({
          prospect_email: 'typed-by-rep@example.com',
          prospect_submitted_email: 'sarah@example.com',
        });
      });
      it('works as before while no visit was recorded and nobody left a contact', async () => {
        expect(await post()).toEqual(saved);
      });
      it.each([
        ['the rep typed an email', { prospect_email: 'sarah@example.com' }],
        ['the rep typed a number', { prospect_phone: '+447700900123' }],
        [
          'another browser gave theirs',
          {
            prospect_submitted_email: 'sarah@example.com',
            prospect_answer_token_hash: sha(FIRST),
            prospect_consent_at: '2026-12-24T09:00:00Z',
          },
        ],
      ])('needs proof once %s', async (_name, row) => {
        await set(row);
        const before = await lead();
        expect(await post('mallory@example.com')).toEqual(elsewhere);
        expect(await lead()).toEqual(before);
      });
      it('lets the first visitor in, but never over another browser’s own details', async () => {
        await set({
          prospect_visit_token_hash: sha(FIRST),
          prospect_answer_token_hash: sha(OTHER),
          prospect_consent_at: '2026-12-24T09:00:00Z',
        });
        s.jar = { prospect_visit: FIRST };
        expect(await post()).toEqual(elsewhere);
      });
      it('holds when the first visit is recorded between the check and the save', async () => {
        s.beforeRpc.save_prospect_contact = () => set({ prospect_visit_token_hash: sha(FIRST) });
        expect(await post('mallory@example.com')).toEqual(elsewhere);
        expect((await lead()).prospect_answer_token_hash).toBeNull();
      });
    });
  }

  it('counts a contact left by request or through the card’s own form', async () => {
    await s.db.query(
      `insert into public.prospect_requests
         (session_id, kind, channel, contact_value, consent_version, requester_token_hash)
       values ($1, 'details', 'email', 'sarah@example.com', 'v1', $2)`,
      [sessionId, sha(FIRST)],
    );
    expect(await quick('mallory@example.com')).toEqual(elsewhere);
    s.jar = { prospect_requests: FIRST };
    expect(await quick()).toEqual(saved);
  });

  it('keeps a real person on a second device: a contact of their own, not on this lead', async () => {
    await set({ prospect_visit_token_hash: sha(FIRST) });
    expect(await quick('tom@example.com')).toEqual(elsewhere);
    expect(await fuller('Tom Hale', 'tom@example.com')).toEqual(saved);
    expect(await shared()).toMatchObject([
      { name: 'Tom Hale', email: 'tom@example.com', session_id: null },
    ]);
  });
  it('does not put a stranger’s name on a lead whose contact the rep typed', async () => {
    await set({ prospect_email: 'sarah@example.com' });
    await fuller('Tom Hale', 'tom@example.com');
    s.jar = {};
    await fuller('Sarah Lin', 'sarah@example.com');
    expect(await shared()).toMatchObject([
      { name: 'Tom Hale', email: 'tom@example.com', session_id: null },
      { name: 'Sarah Lin', email: 'sarah@example.com', session_id: sessionId },
    ]);
  });
  it('keeps the fuller form shut on a held page or when the rep switched forms off', async () => {
    onPersonalPage({ held: true });
    expect((await fuller('Tom Hale', 'tom@example.com')).status).toBe(409);
    onPersonalPage({ rep: { ...rep, contactForm: { ...DEFAULT_CONTACT_FORM, enabled: false } } });
    expect((await fuller('Tom Hale', 'tom@example.com')).status).toBe(409);
    expect(await shared()).toEqual([]);
  });
  it('applies on the rep’s own card too, where no live lead also means the fuller form', async () => {
    onPortfolio();
    await set({ prospect_visit_token_hash: sha(FIRST) });
    expect(await quick()).toEqual(elsewhere);
    s.jar = { prospect_visit: FIRST };
    expect(await quick()).toEqual(saved);
    onPortfolio({ sessionId: null });
    expect(await quick()).toEqual(elsewhere);
  });
});

describe('2. what they agreed to', () => {
  it.each([
    [
      'the personal page',
      (): void => onPersonalPage(),
      quick,
      CAPTURE_CONSENT_VERSION,
      'prospect_page',
    ],
    ['the rep’s own card', (): void => onPortfolio(), quick, CAPTURE_CONSENT_VERSION, 'portfolio'],
    [
      'the details form',
      () => onPersonalPage(),
      details,
      DETAILS_FORM_CONSENT_VERSION,
      'details_form',
    ],
  ] as const)(
    'is recorded with the contact from %s',
    async (_name, open, post, version, source) => {
      open();
      expect(await post()).toEqual(saved);
      expect(await agreed()).toEqual([
        { consent_version: version, source, consent_at: expect.any(String), email_supplied: true },
      ]);
      const { rows } = await s.db.query<{ same: boolean }>(
        `select (e.meta ->> 'consent_at')::timestamptz = s.prospect_consent_at as same
         from public.session_events e join public.sessions s on s.id = e.session_id
        where s.id = $1 and e.type = 'contact_captured'`,
        [sessionId],
      );
      expect(rows).toEqual([{ same: true }]);
    },
  );
  it('saves no contact at all when the agreement cannot be stored', async () => {
    await s.db.exec(
      "alter table public.session_events add constraint test_no_consent check (type <> 'contact_captured') not valid",
    );
    try {
      for (const [, post] of forms) expect((await post()).status).toBe(503);
      expect(await lead()).toMatchObject({
        prospect_submitted_email: null,
        prospect_consent_at: null,
        prospect_answer_token_hash: null,
      });
      expect(s.jar).toEqual({});
    } finally {
      await s.db.exec('alter table public.session_events drop constraint test_no_consent');
    }
  });
});

describe('3. nothing already given is wiped', () => {
  it('keeps name, company and preference when the details form follows on the same page', async () => {
    await quick('+447700900123');
    expect(await more({ name: ' Sarah Lin ', company: 'BuildRite', prefers: 'whatsapp' })).toEqual(
      saved,
    );
    expect(await details('sarah@example.com', { message: 'A quote, please' })).toEqual(saved);
    expect(await lead()).toMatchObject({
      prospect_submitted_email: 'sarah@example.com',
      prospect_submitted_phone: '+447700900123',
      preferred_channel: 'whatsapp',
      prospect_form_answers: [
        { label: 'What would you like from Alex?', value: 'A quote, please' },
        { label: 'Name', value: 'Sarah Lin' },
        { label: 'Company', value: 'BuildRite' },
        { label: 'Best way to reach me', value: 'WhatsApp' },
      ],
    });
  });
  it('replaces an answer only when the same question is answered again', async () => {
    await quick();
    await more({ name: 'Sarah Lin', company: 'BuildRite' });
    await details('sarah@example.com', { company: 'BuildRite Group' });
    expect((await lead()).prospect_form_answers).toEqual([
      { label: 'Company', value: 'BuildRite Group' },
      { label: 'Name', value: 'Sarah Lin' },
    ]);
  });
});

describe('4. the channel they prefer', () => {
  it('is not LinkedIn when all they gave was an email', async () => {
    await quick();
    expect(await more({ prefers: 'linkedin' })).toEqual({
      status: 400,
      error: 'channel_not_offered',
    });
    expect(await more({ prefers: 'whatsapp' })).toEqual({
      status: 400,
      error: 'channel_not_offered',
    });
    expect((await lead()).preferred_channel).toBeNull();
    expect(await more({ prefers: 'email' })).toEqual(saved);
    expect((await lead()).preferred_channel).toBe('email');
  });
  it('never replaces the one the rep picks, even while the visitor is saving', async () => {
    await quick();
    s.beforeRpc.add_prospect_answers = () =>
      s.db.query("select public.set_preferred_channel($1, $2, 'linkedin')", [sessionId, userId]);
    expect(await more({ prefers: 'email' })).toEqual(saved);
    expect(await lead()).toMatchObject({
      preferred_channel: 'linkedin',
      prospect_form_answers: [{ label: 'Best way to reach me', value: 'Email' }],
    });
  });
  it('is only taken from the browser that gave the contact', async () => {
    await quick();
    for (const jar of [{}, { prospect_answers: OTHER }]) {
      s.jar = jar as Record<string, string>;
      expect((await more({ name: 'Mallory' })).status).toBe(404);
    }
    expect((await lead()).prospect_form_answers).toBeNull();
  });
});

describe('5. limits', () => {
  const large = (size: number) =>
    JSON.stringify([
      { label: 'Old question', value: 'x'.repeat(size) },
      { label: 'Older question', value: 'y'.repeat(100) },
    ]);
  it('answers 400 when the merged answers would pass 8 KB, and changes nothing', async () => {
    await quick();
    await set({ prospect_form_answers: large(7900) });
    const before = await lead();
    const tooLong = { status: 400, error: 'answers_too_long' };
    expect(await more({ name: 'n'.repeat(100) })).toEqual(tooLong);
    expect(await details('new@example.com', { message: 'm'.repeat(300) })).toEqual(tooLong);
    expect(await lead()).toEqual(before);
    expect(await agreed()).toHaveLength(1);
  });
  it('still takes the largest set the table itself accepts', async () => {
    await quick();
    await set({ prospect_form_answers: large(7600) });
    expect(await more({ name: 'n'.repeat(100) })).toEqual(saved);
  });

  describe('on a Phone Card', () => {
    beforeEach(() => {
      onPersonalPage({ screenQr: true });
      s.jar = { [screenCookieName(code, sessionId)]: FIRST };
    });
    const shareForm = () => fuller('Tom Hale', 'tom@example.com');
    it('recognises what was shared before the page opened, and keeps it', async () => {
      onPortfolio({ screenQr: true });
      expect(await shareForm()).toEqual(saved);
      onPersonalPage({ screenQr: true });
      expect(await call(readForm, 'GET', undefined)).toEqual(saved);
      expect((await details('other@example.com')).status).toBe(409);
      expect((await lead()).prospect_submitted_email).toBe('tom@example.com');
    });
    it('keeps the page’s own form when an older share form is sent afterwards', async () => {
      expect(await details('other@example.com')).toEqual(saved);
      expect(await shareForm()).toEqual({ status: 409, error: 'details_changed' });
      expect((await lead()).prospect_submitted_email).toBe('other@example.com');
    });
    it('takes one agreement, then its optional extras once, then nothing more', async () => {
      expect(await quick()).toEqual(saved);
      const closed = { status: 409, error: 'answers_changed' };
      expect(await quick('other@example.com')).toEqual(closed);
      expect(await details('other@example.com')).toEqual(closed);
      expect(await more({ name: 'Sarah Lin' })).toEqual(saved);
      expect(await more({ name: 'Somebody Else' })).toEqual(closed);
      expect(await lead()).toMatchObject({
        prospect_submitted_email: 'sarah@example.com',
        prospect_form_answers: [{ label: 'Name', value: 'Sarah Lin' }],
      });
      expect(await agreed()).toHaveLength(1);
    });
  });
});

describe('the migration', () => {
  const functions = [
    'save_page_contact',
    'finish_card_copy',
    'session_has_contact',
    'merge_prospect_answers',
    'prospect_contact_claim',
    'save_prospect_contact',
    'add_prospect_answers',
  ];
  it('is closed to every role but the service role', async () => {
    const { rows } = await s.db.query(
      `select p.proname, r.rolname from pg_proc p cross join pg_roles r
        where p.proname = any($1) and r.rolname in ('anon', 'authenticated', 'service_role')
          and has_function_privilege(r.oid, p.oid, 'execute') order by 1`,
      [functions],
    );
    expect(rows).toEqual(
      [...functions].sort().map((proname) => ({ proname, rolname: 'service_role' })),
    );
  });
  it.each([MIGRATION, '20261224130000_page_offer.sql'])(
    '%s rolls back to exactly what was there, and applies again',
    async (migration) => {
      const sql = readFileSync(`supabase/migrations/${migration}`, 'utf8');
      const rollback = sql
        .slice(sql.indexOf('-- BEGIN ROLLBACK'), sql.indexOf('-- END ROLLBACK'))
        .split('\n')
        .slice(1)
        .map((line) => line.replace(/^-- ?/, ''))
        .join('\n');
      const before = await createTestDb(migration);
      const definitions = async () =>
        (
          await before.query<{ def: string }>(
            `select pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') as def from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' order by 1`,
          )
        ).rows;
      try {
        const original = await definitions();
        await before.exec(sql);
        expect(await definitions()).not.toEqual(original);
        await before.exec(rollback);
        expect(await definitions()).toEqual(original);
        await before.exec(sql);
      } finally {
        await before.close();
      }
    },
  );
});

describe('offer copies and requests', () => {
  const address = 'visitor@example.com';
  const copy = () => {
    onPersonalPage({
      offer: {
        headline: 'Faster lunch',
        price: '£49',
        steps: ['Print'],
        example: 'https://example.com/order',
      },
    });
    return call(emailOffer, 'POST', {
      email: address,
      consent: true,
      consentVersion: OFFER_CONSENT_VERSION,
    });
  };
  const ask = () =>
    call(requestReply, 'POST', {
      contact: address,
      kind: 'details',
      channel: 'email',
      consent: true,
      consentVersion: REQUEST_CONSENT_VERSION,
    });
  it.each([
    ['copy', copy],
    ['ask', ask],
  ] as const)(
    'separates forwarded %s without changing or claiming the original lead',
    async (_, submit) => {
      await set({ prospect_visit_token_hash: sha(FIRST), prospect_email: 'original@example.com' });
      s.jar = { prospect_visit: OTHER };
      expect(await submit()).toMatchObject({ status: 200 });
      expect(await shared()).toMatchObject([{ email: address, session_id: null }]);
      expect(await lead()).toMatchObject({
        prospect_email: 'original@example.com',
        prospect_submitted_email: null,
        prospect_answer_token_hash: null,
      });
      expect(
        (
          await s.db.query('select * from public.prospect_requests where session_id=$1', [
            sessionId,
          ])
        ).rows,
      ).toHaveLength(0);
      expect(s.jar.prospect_answers).toBeTruthy();
    },
  );
  it('checks configuration and rate limits before capture', async () => {
    configured.mockReturnValueOnce(false);
    expect(await copy()).toMatchObject({ status: 503 });
    s.denied = 'offerPerCard';
    expect(await copy()).toMatchObject({ status: 429 });
    expect(await agreed()).toEqual([]);
    expect(await shared()).toEqual([]);
  });
  it('erases the separate visitor by cookie without erasing the original', async () => {
    await set({ prospect_visit_token_hash: sha(FIRST) });
    await copy();
    expect(await shared()).toHaveLength(1);
    const response = await remove(
      new Request('https://x.example/api', {
        method: 'POST',
        headers: { 'sec-fetch-site': 'same-origin' },
      }),
      { params: Promise.resolve({ code }) },
    );
    expect(await response.json()).toMatchObject({ removed: true, scope: 'lead' });
    expect(await shared()).toHaveLength(0);
    expect(await lead()).toMatchObject({ id: sessionId });
  });
  it('stores the copy request before a visit has landed', async () => {
    expect(await copy()).toEqual({ status: 200, sent: true });
    expect(await lead()).toMatchObject({ prospect_submitted_email: address });
  });
  it('opens a request without stored proof on a blank lead', async () => {
    expect(await ask()).toMatchObject({ request: { status: 'open' } });
  });
  it.each([copy, ask])(
    'protects filled leads without proof and retains separate contacts after deletion',
    async (submit) => {
      await set({ prospect_email: 'original@example.com' });
      await submit();
      expect(await shared()).toMatchObject([{ email: address, session_id: null }]);
      await s.db.query('select public.delete_session($1,$2)', [sessionId, userId]);
      expect(await shared()).toMatchObject([{ email: address, source_session_id: null }]);
    },
  );
  it.each(['throw', 'skipped'])('keeps the lead and records copy failure on %s', async (mode) => {
    await set({ prospect_visit_token_hash: sha(FIRST) });
    s.jar = { prospect_visit: FIRST };
    if (mode === 'throw') send.mockRejectedValueOnce(new Error('offline'));
    else send.mockResolvedValueOnce('skipped');
    expect(await copy()).toEqual({ status: 200, sent: false, recorded: true });
    expect(await lead()).toMatchObject({ prospect_submitted_email: address });
    expect(
      (
        await s.db.query(
          "select type from public.session_events where session_id=$1 and type like 'page_email%'",
          [sessionId],
        )
      ).rows,
    ).toEqual([{ type: 'page_email_failed' }]);
  });
  it('does not let a submitted Phone Card replace another open request', async () => {
    await ask();
    const open = async () =>
      (
        await s.db.query(
          "select id from public.prospect_requests where session_id=$1 and status='open'",
          [sessionId],
        )
      ).rows;
    const original = await open();
    expect(original).toHaveLength(1);
    onPersonalPage({ screenQr: true });
    s.jar = { [screenCookieName(code, sessionId)]: FIRST };
    await set({
      prospect_answer_token_hash: sha(FIRST),
      prospect_consent_at: new Date().toISOString(),
    });
    await ask();
    expect(await open()).toEqual(original);
  });
  it.each([true, false])(
    'waits for delivery before queuing alerts (separate %s)',
    async (separate) => {
      if (separate) await set({ prospect_email: 'original@example.com' });
      const jobs = async () =>
        (
          await s.db.query(
            "select type from public.jobs where user_id=$1 and type in ('notify_contact','notify_card_lead')",
            [userId],
          )
        ).rows;
      let during;
      send.mockImplementationOnce(async () => {
        during = await jobs();
        return 'skipped';
      });
      await copy();
      expect(during).toEqual([]);
      expect(await jobs()).toHaveLength(1);
    },
  );
  it('records failure on a duplicate and preserves its previous note', async () => {
    await set({ prospect_email: 'original@example.com' });
    await copy();
    await s.db.query(
      "update public.card_leads set note='Prior note', notified_at=now() where user_id=$1",
      [userId],
    );
    send.mockResolvedValueOnce('skipped');
    const receipt = await copy();
    expect(
      (
        await s.db.query('select note,notified_at from public.card_leads where user_id=$1', [
          userId,
        ])
      ).rows,
    ).toEqual([
      { note: expect.stringMatching(/Prior note[\s\S]*Copy not sent/), notified_at: null },
    ]);
    expect(receipt).toMatchObject({ sent: false, recorded: true });
  });
  it('keeps a full visitor note when recording a failed duplicate copy', async () => {
    await set({ prospect_email: 'original@example.com' });
    await copy();
    await s.db.query("update public.card_leads set note=repeat('a',300) where user_id=$1", [
      userId,
    ]);
    send.mockResolvedValueOnce('skipped');
    expect(await copy()).toMatchObject({ sent: false, recorded: true });
    expect(
      (await s.db.query('select note from public.card_leads where user_id=$1', [userId])).rows,
    ).toEqual([{ note: 'a'.repeat(300) + ' Copy not sent. Please email the visitor.' }]);
  });
  it('keeps contact without promising a follow-up when event recording fails', async () => {
    send.mockImplementationOnce(async () => {
      await s.db.exec(
        "alter table public.session_events add constraint reject_failure check (type <> 'page_email_failed') not valid",
      );
      return 'skipped';
    });
    try {
      expect(await copy()).toMatchObject({ sent: false, recorded: false });
      expect(await lead()).toMatchObject({ prospect_submitted_email: address });
    } finally {
      await s.db.exec('alter table public.session_events drop constraint reject_failure');
    }
  });
  it('records a failed separate copy on that contact', async () => {
    await set({ prospect_email: 'original@example.com' });
    send.mockResolvedValueOnce('skipped');
    expect(await copy()).toEqual({ status: 200, sent: false, recorded: true });
    expect(
      (
        await s.db.query('select note from public.card_leads where visitor_token_hash=$1', [
          sha(s.jar.prospect_answers!),
        ])
      ).rows,
    ).toEqual([{ note: 'Copy not sent. Please email the visitor.' }]);
  });
  it('accepts the onboarding price column', async () => {
    await s.db.query(
      "insert into public.playbook_entries(user_id,problem,headline,price) values ($1,'Lunch','Fast','£49')",
      [userId],
    );
  });
  it('sends the public offer and records versioned consent with browser proof', async () => {
    await set({ prospect_visit_token_hash: sha(FIRST) });
    s.jar = { prospect_visit: FIRST };
    expect(await copy()).toEqual({ status: 200, sent: true });
    expect(await lead()).toMatchObject({ prospect_submitted_email: address });
    expect(await agreed()).toMatchObject([{ consent_version: OFFER_CONSENT_VERSION }]);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: address,
        text: expect.stringMatching(/£49[\s\S]*Print[\s\S]*example.com\/order/),
      }),
    );
  });
  it('still accepts the original visitor request', async () => {
    await set({ prospect_visit_token_hash: sha(FIRST) });
    s.jar = { prospect_visit: FIRST };
    expect(await ask()).toMatchObject({ status: 200, request: { status: 'open' } });
    expect(await shared()).toHaveLength(0);
  });
  it('rechecks erasure before saving or sending', async () => {
    send.mockClear();
    s.beforeRpc.save_page_contact = () => set({ erasure_requested_at: new Date().toISOString() });
    expect(await copy()).toMatchObject({ status: 404 });
    expect(send).not.toHaveBeenCalled();
  });
  it('keeps the phone fallback separate on a visit mismatch', async () => {
    await set({ prospect_visit_token_hash: sha(FIRST) });
    const result = await call(requestReply, 'POST', {
      contact: '+447700900123',
      kind: 'details',
      channel: 'whatsapp',
      consent: true,
      consentVersion: REQUEST_CONSENT_VERSION,
    });
    expect(result).toMatchObject({ status: 409, error: 'details_needed' });
    const response = await share(
      new Request('https://x.example/share?separate=1', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'New Visitor',
          email: address,
          phone: '+447700900123',
          consent: true,
        }),
      }),
      { params: Promise.resolve({ code }) },
    );
    expect(response.status).toBe(200);
    expect(await shared()).toMatchObject([
      { name: 'New Visitor', email: address, session_id: null },
    ]);
  });
  it('allows just one default per rep', async () => {
    const insert = (problem: string) =>
      s.db.query(
        'insert into public.playbook_entries(user_id,problem,is_default) values ($1,$2,true)',
        [userId, problem],
      );
    await insert('Lunch');
    await expect(insert('Dinner')).rejects.toMatchObject({ code: '23505' });
  });
});
