import type { ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import LeadPage from '@/app/(app)/sessions/[id]/edit/page';
import type { Row } from '@/lib/db/types';

const m = vi.hoisted(() => ({
  session: {} as Partial<Row<'sessions'>>,
  profileRow: null as unknown,
  flags: {
    AUTOPILOT_ENABLED: true,
    FOLLOWUP_COMPOSER_ENABLED: true,
    PERSON_ENRICH_ENABLED: true,
    APIFY_TOKEN: 'unused-test-token',
    NEXT_PUBLIC_APP_URL: 'https://example.test',
    NEEDS_SUMMARY_ENABLED: false,
    PLAN_PITCH_ENABLED: false,
  },
}));
vi.mock('@/lib/env', () => ({ env: m.flags }));
vi.mock('@/lib/db/rep', () => ({
  getSessionForRep: async () => m.session,
  getEvent: async () => null,
  getProfile: async () => ({ full_name: 'Maya Example' }),
  getBusinessProfile: async () => null,
  listEvents: async () => [],
  listPlaybookProblems: async () => [],
}));
vi.mock('@/lib/db/server', () => ({ requireRep: async () => ({ userId: 'rep' }) }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: (table: string) => {
      if (
        ['chat_messages', 'card_leads', 'session_events'].includes(table) &&
        m.flags.NEEDS_SUMMARY_ENABLED
      ) {
        const unavailable = async () => ({ data: null, error: { code: 'test_offline' } });
        const query = {
          select: () => query,
          eq: () => query,
          in: () => query,
          order: () => query,
          not: () => query,
          limit: unavailable,
        };
        return query;
      }
      if (!['bookings', 'joined_lead_captures', 'lead_profile'].includes(table))
        throw new Error(`Unexpected read of ${table}`);
      const result = { data: [], error: null };
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        order: () => chain,
        limit: async () => result,
        maybeSingle: async () => ({ data: m.profileRow, error: null }),
        then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
      };
      return chain;
    },
  }),
}));
vi.mock('@/lib/db/requests', () => ({
  listProspectRequests: async () => [],
  latestRequestStatus: async () => null,
}));
vi.mock('@/lib/db/lead-page', () => ({
  ensureLeadPage: async () => null,
  savedLeadPage: async () => null,
  leadFollowupOffer: async () => null,
}));
vi.mock('@/lib/autopilot/view', () => ({
  getAutopilotSettings: async () => ({ enabled: true, paused: false }),
  leadSend: async () => ({ kind: 'first', state: 'held', reason: 'no_email', version: 1 }),
}));
vi.mock('@/lib/mailbox', () => ({ getConnection: async () => ({ status: 'connected' }) }));
vi.mock('@/lib/followup/store', () => ({
  loadComposerState: async () => ({ latest: {}, pending: null, reminder: null, history: [] }),
}));
vi.mock('@/app/(app)/sessions/[id]/edit/run', async (original) => ({
  ...(await original<typeof import('@/app/(app)/sessions/[id]/edit/run')>()),
  CaptureRun: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/app/(app)/sessions/[id]/edit/about-them', () => ({ AboutThem: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const id = '11111111-1111-4111-8111-111111111111';
const url = 'https://www.linkedin.com/in/made-up-lead';

beforeEach(() => {
  m.flags.FOLLOWUP_COMPOSER_ENABLED = true;
  m.flags.NEEDS_SUMMARY_ENABLED = false;
  m.flags.PLAN_PITCH_ENABLED = false;
  m.profileRow = null;
  m.session = {
    id,
    user_id: 'rep',
    status: 'active',
    event_id: 'example-event',
    details_revision: 1,
    registered_at: '2026-12-24T09:00:00Z',
    prospect_name: null,
    prospect_email: null,
    linkedin_url: url,
    problems: ['Delivery'],
  };
});

it('continues explicit event capture only for the event that owns the session', async () => {
  for (const captureEvent of ['example-event', 'other', undefined]) {
    const page = await LeadPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({ captureEvent }),
    });
    expect(page.props.eventId).toBe(captureEvent === 'example-event' ? captureEvent : undefined);
  }
});

async function leadPage() {
  const stream = await renderToReadableStream(
    await LeadPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({ tab: 'follow' }),
    }),
  );
  await stream.allReady;
  return new Response(stream).text();
}

async function followup() {
  const html = await leadPage();
  return html.match(/<section id="follow".*?(?=<section[^>]*><h2[^>]*>Talked about)/)?.[0] ?? '';
}

it('keeps the Plan fold with F20 off and shows saved facts before their page with F20 on', async () => {
  m.flags.PLAN_PITCH_ENABLED = true;
  m.session.research = {
    plan_details_revision: 1,
    plan: {
      their_real_problem: 'A delivery handoff',
      why_now: null,
      constraints: ['Keep the existing schedule'],
      best_service: 'Delivery support',
      angle: 'Start with the handoff',
      usable_context: [],
      never_mention: ['Hidden side project'],
      intent: 'unknown',
      next_step: 'Ask who owns dispatch.',
    },
  };
  m.session.prospect_form_answers = [{ label: 'Note', value: 'Please send a checklist.' }];
  const off = await leadPage();
  expect(off).toContain('Plan (only you)');
  expect(off).not.toContain('What they need');

  m.flags.NEEDS_SUMMARY_ENABLED = true;
  const on = await leadPage();
  expect(on).not.toContain('Plan (only you)');
  expect(on).toMatch(/What they need.*Please send a checklist\..*id="page"/s);
  expect(on).toContain('How we know');
  expect(on.replaceAll('<!-- -->', '')).toContain('Kept private: 1 detail');
  expect(on).not.toContain('Hidden side project');
  expect(on).toContain('id="follow"');
});

it.each([
  [true, 'Copy &amp; open LinkedIn'],
  [false, 'Copy draft &amp; open LinkedIn'],
])(
  'shows a usable nameless LinkedIn draft first with the composer flag %s',
  async (enabled, label) => {
    m.flags.FOLLOWUP_COMPOSER_ENABLED = enabled;
    const html = await followup();
    expect(html).toContain('Hi, good to meet you');
    const button = html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0];
    expect(button).toBeDefined();
    expect(button).not.toMatch(/ disabled|aria-disabled="true"/);
    expect(html).toMatch(/href="[^"]+tab=details[^"]+#email">Add email</);
    expect(html).not.toContain('>No email<');
    expect(html.split('<summary>More</summary>')[0]).toContain(label);
  },
);

it.each([true, false])(
  'keeps a mismatched LinkedIn profile out of the follow-up with the flag %s',
  async (enabled) => {
    m.flags.FOLLOWUP_COMPOSER_ENABLED = enabled;
    m.session.prospect_name = 'Maya Example';
    m.profileRow = { status: 'done', url, profile_name: 'Sam Fictional' };
    const html = await followup();
    expect(html).toContain('No email');
    expect(html).not.toMatch(/open LinkedIn|made-up-lead/);
  },
);

it.each([
  [true, '+447700900123', 'Get WhatsApp ready'],
  [false, '+447700900123', 'Open WhatsApp'],
  [true, '0012345', 'Get Text ready'],
  [false, '0012345', 'Open Text'],
])(
  'surfaces phone-only follow-up with the composer flag %s and number %s',
  async (enabled, phone, label) => {
    m.flags.FOLLOWUP_COMPOSER_ENABLED = enabled;
    m.session.linkedin_url = null;
    m.session.prospect_phone = phone;
    const html = await followup();
    expect(html).toContain(label);
    expect(html).not.toContain('>No email<');
    expect(html.split('<summary>More</summary>')[0]).toContain(label);
  },
);
