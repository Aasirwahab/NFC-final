import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://x' } }));
vi.mock('@/lib/email/mailer', () => ({ sendEmail: vi.fn() }));

const state = vi.hoisted(() => ({
  calls: [] as [string, string, ...unknown[]][],
  rows: {} as Record<string, unknown>,
}));

// A chain that records every filter and answers each table with the configured row(s).
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    auth: { admin: { getUserById: async () => ({ data: { user: { email: 'rep@x.test' } } }) } },
    from: (table: string) => {
      const result = () => {
        const data = state.rows[table] ?? null;
        return { data, error: null, count: 0 };
      };
      const chain: Record<string, unknown> = new Proxy(
        {},
        {
          get: (_t, method: string) => {
            if (method === 'then')
              return (resolve: (v: unknown) => void) =>
                resolve({ ...result(), data: [].concat((state.rows[table] as never) ?? []) });
            if (method === 'maybeSingle') return async () => result();
            return (...args: unknown[]) => {
              state.calls.push([table, method, ...args]);
              return chain;
            };
          },
        },
      );
      return chain;
    },
  }),
}));

import { productionFollowupDeps } from '@/lib/followup/deps';
import { productionNotifyContactDeps } from '@/lib/notify/contact-deps';
import { productionNotifyTapDeps } from '@/lib/notify/deps';
import { productionEventDigestDeps } from '@/lib/notify/digest-deps';
import { listFollowups, listSessions } from '@/lib/db/rep';
import { listUpcomingBookings } from '@/lib/db/bookings';
import { listProspectRequests } from '@/lib/db/requests';
import { previewForRep } from '@/lib/db/landing';

const pending = { status: 'active', user_id: 'u1', erasure_requested_at: '2026-12-08T10:00:00Z' };
const hides = (table: string, column: string) =>
  state.calls.some(([t, m, c, v]) => t === table && m === 'is' && c === column && v === null);

beforeEach(() => {
  state.calls = [];
  state.rows = { sessions: pending, events: { name: 'E' }, profiles: { full_name: 'Rep' } };
});

it('sends no contact, tap or follow-up work for a session with a pending removal', async () => {
  expect(await productionNotifyContactDeps().load('s1', 'contact')).toBeNull();
  expect(await productionNotifyContactDeps().load('s1', 'request')).toBeNull();
  expect(await productionNotifyTapDeps().load('s1')).toBeNull();
  expect(await productionFollowupDeps().load('s1')).toBeNull();
});

it('still loads the same session once the removal is restored', async () => {
  state.rows.sessions = {
    ...pending,
    erasure_requested_at: null,
    first_viewed_at: null,
    problems: [],
    custom_problems: null,
  };
  expect(await productionNotifyTapDeps().load('s1')).not.toBeNull();
  expect(await productionFollowupDeps().load('s1')).not.toBeNull();
});

it('leaves pending sessions out of the digest and every rep list', async () => {
  state.rows.sessions = [];
  await productionEventDigestDeps().load('e1', 'u1');
  expect(hides('sessions', 'erasure_requested_at')).toBe(true);

  const reads: [() => Promise<unknown>, string, string][] = [
    [() => listSessions('u1'), 'sessions', 'erasure_requested_at'],
    [() => listProspectRequests('u1'), 'sessions', 'erasure_requested_at'],
    [() => listFollowups('u1'), 'followup_drafts', 'sessions.erasure_requested_at'],
    [() => listUpcomingBookings('u1'), 'bookings', 'sessions.erasure_requested_at'],
    [() => previewForRep('u1', 's1'), 'sessions', 'erasure_requested_at'],
  ];
  for (const [read, table, column] of reads) {
    state.calls = [];
    state.rows = {};
    await read();
    expect(hides(table, column), `${table}.${column}`).toBe(true);
  }
});

it('collapses multi-channel drafts to one legacy channel per lead when the composer is off', async () => {
  const session = {
    prospect_name: 'Sam',
    prospect_company: null,
    linkedin_url: null,
    prospect_email: null,
    event_sequence_number: 1,
    colour_tag: 'blue',
  };
  state.rows.followup_drafts = [
    { session_id: 's1', channel: 'whatsapp', draft_text: 'First', sessions: session },
    { session_id: 's1', channel: 'sms', draft_text: 'Second', sessions: session },
    { session_id: 's2', channel: 'email', draft_text: 'Email', sessions: session },
  ];
  expect(await listFollowups('u1')).toMatchObject([
    { sessionId: 's1', channel: 'none', text: 'First' },
    { sessionId: 's2', channel: 'email', text: 'Email' },
  ]);
});

import { productionNotifyCardLeadDeps } from '@/lib/notify/card-lead-deps';
import { contactAlertEmail } from '@/lib/email/contact-alert';
it('still alerts a separate contact during source removal', async () => {
  state.rows.card_leads = {
    user_id: 'u1',
    sessions: null,
    source: pending,
    email: 'visitor@example.com',
  };
  expect(await productionNotifyCardLeadDeps().load('l')).toMatchObject({
    email: 'visitor@example.com',
  });
});
it('includes the failed copy for this submission in both alert formats', async () => {
  const consent = '2026-12-24T12:00:00Z';
  state.rows.sessions = {
    ...pending,
    erasure_requested_at: null,
    prospect_submitted_email: 'visitor@example.com',
    prospect_consent_at: consent,
  };
  state.rows.session_events = { id: 'failure', type: 'page_email_failed' };
  const data = await productionNotifyContactDeps().load('s1', 'contact');
  const mail = contactAlertEmail({ ...data!, sessionUrl: 'https://x' });
  for (const part of [mail.text, mail.html])
    expect(part).toContain('Copy not sent. Please email the visitor.');
  expect(state.calls).toContainEqual(['session_events', 'eq', 'meta->>consent_at', consent]);
});
