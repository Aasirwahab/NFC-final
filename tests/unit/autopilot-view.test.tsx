import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const testData = vi.hoisted(() => ({
  secret: 'local-test-secret-made-up-1234567890',
  optOutReason: null as string | null,
  optOut: vi.fn(),
  sends: [] as unknown[],
  profile: null as unknown,
}));
vi.mock('@/lib/env', () => ({
  env: {
    AUTOPILOT_SECRET_KEY: testData.secret,
    PERSON_ENRICH_ENABLED: true,
    APIFY_TOKEN: 'unused-test-token',
  },
}));
vi.mock('@/lib/autopilot/service', () => ({ optOut: testData.optOut }));
vi.mock('@/lib/db/rep', () => ({ getProfile: async () => ({ full_name: 'Sam Example' }) }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: (table: string) => {
      if (table === 'autopilot_sends') {
        let start = 0;
        let size = Infinity;
        const chain = {
          select: () => chain,
          eq: () => chain,
          or: () => chain,
          is: () => chain,
          order: () => chain,
          gt: (_key: string, id: string) => {
            start = testData.sends.findIndex((r) => (r as { id: string }).id === id) + 1;
            return chain;
          },
          limit: (n: number) => {
            size = n;
            return chain;
          },
          returns: async () => ({ data: testData.sends.slice(start, start + size), error: null }),
        };
        return chain;
      }
      if (table === 'lead_profile')
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: testData.profile, error: null }) }),
          }),
        };
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: testData.optOutReason ? { reason: testData.optOutReason } : null,
                error: null,
              }),
            }),
          }),
        }),
      };
    },
  }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { AutopilotLists, foldMailbox, goingOut, resultLine } from '@/app/(app)/autopilot/lists';
import OptOutPage from '@/app/u/[token]/page';
import { optOutToken } from '@/lib/mailbox/crypto';
import { AutopilotCard } from '@/app/(app)/settings/follow-up/autopilot-card';
import { AutopilotStatus } from '@/app/(app)/autopilot/status';
import { AutopilotToday } from '@/app/(app)/autopilot/today-row';
import { clock, minuteOf, needCopy, whenLabel } from '@/lib/autopilot/copy';
import { HOLD_REASONS } from '@/lib/autopilot/types';
import {
  countResults,
  listSends,
  reallyGoing,
  sortSends,
  type AutopilotView,
} from '@/lib/autopilot/view';

const NOW = Date.parse('2027-01-11T20:00:00Z');
const NINE = '2027-01-12T09:00:00Z';
const row = (patch: object = {}) => ({
  id: crypto.randomUUID(),
  created_at: NINE,
  session_id: crypto.randomUUID(),
  kind: 'first',
  state: 'planned',
  reason: null,
  due_at: NINE,
  version: 1,
  subject: 'Good to meet you',
  body: 'Hi Tom',
  to_email: 'tom@example.com',
  sessions: { prospect_name: 'Tom Smith', prospect_company: null },
  ...patch,
});
const on = { enabled: true, paused: false };

describe('sorting', () => {
  it('keeps imminent sends visible behind a full page of newer holds', async () => {
    const oldest = row({ created_at: '2027-01-01T00:00:00Z' });
    testData.sends = [
      ...Array.from({ length: 500 }, () => row({ state: 'held', reason: 'no_topic' })),
      oldest,
    ];
    try {
      const result = await listSends('rep', NOW);
      expect(result.upcoming.map((item) => item.sessionId)).toEqual([oldest.session_id]);
      expect(result.needs).toHaveLength(500);
    } finally {
      testData.sends = [];
    }
  });
  it('labels a nameless LinkedIn lead on hold for email', () => {
    const { needs } = sortSends(
      [
        row({
          state: 'held',
          reason: 'no_email',
          to_email: null,
          sessions: {
            prospect_name: null,
            prospect_company: null,
            linkedin_url: 'https://www.linkedin.com/in/example-badge-413',
          },
        }),
      ],
      NOW,
    );
    expect(needs[0]?.name).toBe('example badge 413');
  });
  it('splits what goes from what needs the rep, and keeps quiet about the rest', () => {
    const { upcoming, needs } = sortSends(
      [
        row(),
        row({ due_at: '2027-01-11T12:00:00Z' }), // eight hours late
        row({ state: 'held', reason: 'no_topic', due_at: null }),
        row({ state: 'held', reason: 'rep_hold', due_at: null }),
        row({ state: 'held', reason: 'paused', due_at: null }),
        row({ state: 'held', reason: 'checking', due_at: null }),
        row({ state: 'failed', reason: 'unsure', due_at: null }),
      ],
      NOW,
    );
    expect(upcoming).toHaveLength(2);
    expect(upcoming[1]).toMatchObject({ checking: true });
    expect(needs.map((n) => n.reason)).toEqual(['late', 'no_topic', 'unsure']);
  });

  it('never says something goes out that is held back', () => {
    const sends = sortSends([row(), row()], NOW);
    expect(reallyGoing(sends, on, { status: 'connected' }).upcoming).toHaveLength(2);
    expect(reallyGoing(sends, { ...on, paused: true }, { status: 'connected' }).upcoming).toEqual(
      [],
    );
    for (const mailbox of [null, { status: 'disconnected' as const }]) {
      const held = reallyGoing(sends, on, mailbox);
      expect(held.upcoming).toEqual([]);
      expect(foldMailbox(held.needs)).toEqual({ items: [], mailbox: 2 });
    }
  });

  it('counts people, not messages, and only those written to', () => {
    const events = [
      { session_id: 'a', kind: 'sent' },
      { session_id: 'a', kind: 'sent' },
      { session_id: 'b', kind: 'sent' },
      { session_id: 'a', kind: 'replied' },
      { session_id: 'z', kind: 'booked' },
    ];
    expect(countResults(events)).toEqual({ sent: 2, replied: 1, booked: 0 });
    expect(resultLine({ sent: 6, replied: 1, booked: 1 })).toBe('Sent 6 · 1 replied · 1 booked');
    expect(countResults([{ session_id: 'a', kind: 'replied' }])).toBeNull();
  });
});

describe('words', () => {
  it('says when in the rep’s own time', () => {
    const { upcoming } = sortSends([row(), row(), row({ due_at: '2027-01-13T09:00:00Z' })], NOW);
    expect(goingOut(upcoming, NOW, 'Europe/London')).toBe('2 go out tomorrow at 9:00');
    expect(
      goingOut(upcoming.slice(0, 1), Date.parse('2027-01-12T07:30:00Z'), 'Europe/London'),
    ).toBe('1 goes out at 9:00');
    expect(goingOut([], NOW, 'Europe/London')).toBe('Nothing waiting to go');
    expect(whenLabel(Date.parse('2027-01-14T09:00:00Z'), NOW, 'Europe/London')).toBe(
      'Thu 14 Jan at 9:00',
    );
    expect(whenLabel(Date.parse(NINE), NOW, 'Asia/Colombo')).toBe('at 14:30');
  });
  it('reads and writes the time field', () => {
    expect(clock(540)).toBe('09:00');
    expect(minuteOf('09:00')).toBe(540);
    for (const bad of ['', '24:00', '9:00', 'x']) expect(minuteOf(bad)).toBeNull();
  });
  it('has a reason and exactly one button for everything that can wait', () => {
    for (const reason of [
      ...HOLD_REASONS.filter((r) => r !== 'paused'),
      'unsure',
      'refused',
      'late',
    ]) {
      const copy = needCopy(reason, 'lead');
      expect(copy.text.length, reason).toBeGreaterThan(3);
      expect('action' in copy !== 'href' in copy, reason).toBe(true);
    }
  });
});

it('shows the message, Stop and Edit, and one Reconnect for a signed-out mailbox', () => {
  const view: AutopilotView = {
    settings: { ...on, sendMinute: 540, approvedCount: 3 },
    connection: null,
    results: null,
    ...sortSends(
      [
        row({ body: '<b>Hi</b>' }),
        row({ state: 'held', reason: 'mailbox', due_at: null }),
        row({ state: 'held', reason: 'mailbox', due_at: null }),
        row({ state: 'held', reason: 'needs_approval', due_at: null }),
      ],
      NOW,
    ),
  };
  const html = renderToStaticMarkup(
    <AutopilotLists view={view} now={NOW} timeZone="Europe/London" />,
  );
  expect(html.match(/Reconnect/g)).toHaveLength(1);
  expect(html).toContain('2 waiting');
  expect(html).toContain('>Stop</button>');
  expect(html).toContain('>Edit</button>');
  expect(html.match(/>Send now<\/button>/g)).toHaveLength(1);
  expect(html).not.toContain('>Send all now</button>');
  expect(html).toContain('>Approve</button>');
  expect(html).not.toContain('<b>Hi</b>');
});

it('offers Send now only for planned first messages, with one bulk control and immediate status', () => {
  const view: AutopilotView = {
    settings: { ...on, sendMinute: 540, approvedCount: 3 },
    connection: { provider: 'fake', address: 'rep@example.test', status: 'connected' },
    results: null,
    ...sortSends(
      [
        row(),
        row(),
        row({ kind: 'nudge' }),
        row({ send_now_version: 1, due_at: new Date(NOW).toISOString() }),
        row({ send_now_version: 1, state: 'sending', due_at: new Date(NOW).toISOString() }),
      ],
      NOW,
    ),
  };
  const html = renderToStaticMarkup(<AutopilotLists view={view} now={NOW} timeZone="UTC" />);
  expect(html.match(/>Send now<\/button>/g)).toHaveLength(2);
  expect(html.match(/>Send all now<\/button>/g)).toHaveLength(1);
  expect(html).toContain('Going out now');
  expect(html).toContain('Sending');

  const props = {
    sessionId: 'lead',
    settings: view.settings,
    connected: true,
    now: new Date(NOW),
    timezone: 'UTC',
    send: { ...view.upcoming.at(-1)!, state: 'planned', reason: null, sentAt: null },
  };
  const first = { ...props.send, kind: 'first' as const };
  expect(renderToStaticMarkup(<AutopilotStatus {...props} send={first} />)).toContain(
    '>Send now</button>',
  );
  expect(
    renderToStaticMarkup(<AutopilotStatus {...props} send={{ ...first, kind: 'nudge' }} />),
  ).not.toContain('>Send now</button>');
  const sending = renderToStaticMarkup(
    <AutopilotStatus {...props} send={{ ...first, sendNow: true }} />,
  );
  expect(sending).toContain('Going out now');
  expect(sending).not.toContain('>Send now</button>');
});

it('shows one pretend connect button and lets the rep switch off while reconnect is needed', () => {
  const connect = renderToStaticMarkup(
    <AutopilotCard providers={['fake']} connection={null} enabled={false} sendMinute={540} />,
  );
  expect(connect).toContain('Connect Test mailbox');
  expect(connect).not.toContain('type="checkbox"');
  const disconnected = renderToStaticMarkup(
    <AutopilotCard
      providers={['fake']}
      connection={{ provider: 'fake', address: 'rep@example.com', status: 'disconnected' }}
      enabled
      sendMinute={540}
    />,
  );
  expect(disconnected).toContain('signed out');
  expect(disconnected).toContain('Connect Test mailbox');
  expect(disconnected).toMatch(/<input[^>]+type="checkbox"[^>]*checked/);
  const switchedOff = renderToStaticMarkup(
    <AutopilotCard
      providers={['fake']}
      connection={{ provider: 'fake', address: 'rep@example.com', status: 'connected' }}
      enabled={false}
      sendMinute={540}
    />,
  );
  expect(switchedOff).toContain('Send my follow-ups');
  expect(switchedOff).toMatch(/type="checkbox"/);
  expect(switchedOff).not.toMatch(/<input[^>]+checked/);
});

it('shows three approval previews, the exact address to confirm, and the sent results', () => {
  const view: AutopilotView = {
    settings: { ...on, sendMinute: 540, approvedCount: 0 },
    connection: null,
    results: { sent: 6, replied: 1, booked: 1 },
    ...sortSends(
      [
        ...Array.from({ length: 3 }, () =>
          row({ state: 'held', reason: 'needs_approval', due_at: null }),
        ),
        row({ state: 'held', reason: 'unconfirmed_address', to_email: 'check-this@example.com' }),
      ],
      NOW,
    ),
  };
  const html = renderToStaticMarkup(
    <>
      <AutopilotToday
        read={{ ok: true, value: view }}
        now={new Date(NOW)}
        timeZone="Europe/London"
      />
      <AutopilotLists view={view} now={NOW} timeZone="Europe/London" />
    </>,
  );
  expect(html.match(/>Approve<\/button>/g)).toHaveLength(3);
  expect(html).toContain('check-this@example.com');
  expect(html).toContain('Confirm their email');
  expect(html).toContain('Sent 6');
  expect(html).not.toMatch(/need you|needs you|1 replied|1 booked/);
});

it('shows a public Stop emails button before opting out and a confirmation afterwards', async () => {
  const token = optOutToken(
    testData.secret,
    '22222222-2222-4222-8222-222222222222',
    'ab'.repeat(32),
  );
  const props = { params: Promise.resolve({ token }), searchParams: Promise.resolve({}) };
  testData.optOutReason = null;
  const before = renderToStaticMarkup(await OptOutPage(props));
  expect(before).toContain('Stop emails from Sam?');
  expect(before).toContain('>Stop emails</button>');
  expect(testData.optOut).not.toHaveBeenCalled();

  testData.optOutReason = 'opted_out';
  const after = renderToStaticMarkup(await OptOutPage(props));
  expect(after).toContain('>Done</h1>');
  expect(after).not.toContain('>Stop emails</button>');
});

it('renders a single bulk control with the exact draft available for each person', async () => {
  const { BatchReview } = await import('@/app/(app)/autopilot/batch-review');
  const html = renderToStaticMarkup(
    <BatchReview
      items={[
        {
          sessionId: 'one',
          kind: 'first',
          version: 1,
          name: 'Ana Example',
          email: 'ana@corp.test',
          headline: 'Your next chef in 14 days',
          subject: 'Hello',
          text: 'Hi Ana,\n\nExact email',
          key: 'one',
        },
        {
          sessionId: 'two',
          kind: 'first',
          version: 1,
          name: 'Bea Example',
          email: 'bea@corp.test',
          subject: 'Hello',
          text: 'Hi Bea,\n\nSecond email',
          key: 'two',
        },
      ]}
    />,
  );
  expect(html).toMatch(
    /<section[^>]*>.*<ul>.*<summary[^>]*>.*lucide-chevron-right.*Your next chef in 14 days<\/small>.*<\/summary>.*<\/ul>.*class="[^"]*w-full[^"]*"[^>]*>Send all 2<\/button>.*<\/section>/s,
  );
  expect(html.split('</summary>')[0]).not.toContain('Hi Ana');
  expect(html).toContain('Leave Ana Example out');
  expect(html).toContain('Exact email');
});

it('shows the submitted address while a previously missing email is being replanned', () => {
  const html = renderToStaticMarkup(
    <AutopilotStatus
      sessionId="ella"
      settings={{ ...on, sendMinute: 540, approvedCount: 3 }}
      connected
      now={new Date(NOW)}
      timezone="Europe/London"
      submittedEmail="ella@mossworks.test"
      send={{
        kind: 'first',
        state: 'held',
        reason: 'no_email',
        dueAt: null,
        sentAt: null,
        subject: '',
        body: '',
        version: 1,
        email: null,
      }}
    />,
  );
  expect(html).toContain('ella@mossworks.test');
  expect(html).toContain('Checking email');
  expect(html).not.toContain('No email');
});

it('shows the limit, typo action, and sent-row bounce action', () => {
  const view: AutopilotView = {
    settings: { ...on, sendMinute: 540, approvedCount: 3 },
    connection: { provider: 'google', address: 'rep@company.example', status: 'connected' },
    results: null,
    ...sortSends(
      [
        row({ limit_deferred: true }),
        row({ state: 'held', reason: 'check_email', to_email: 'tom@gmial.com' }),
      ],
      NOW,
    ),
  };
  const sent = [
    {
      sessionId: 'older',
      kind: 'first' as const,
      name: 'Tom',
      version: 1,
      sentAt: NOW,
      bounced: false,
    },
  ];
  const list = renderToStaticMarkup(
    <AutopilotLists view={view} sent={sent} now={NOW} timeZone="UTC" />,
  );
  expect(list).toContain('Daily limit reached');
  expect(list).toContain('Check this email');
  expect(list).toContain('Use gmail.com?');
  expect(list).toContain('It bounced');
  const today = renderToStaticMarkup(
    <AutopilotToday read={{ ok: true, value: view }} now={new Date(NOW)} timeZone="UTC" />,
  );
  expect(today).toContain('Daily limit reached');
});

it('puts the bounce action in the lead’s More menu and asks for a replacement after a bounce', () => {
  const props = {
    sessionId: 'lead',
    settings: { ...on, sendMinute: 540, approvedCount: 3 },
    connected: true,
    now: new Date(NOW),
    timezone: 'UTC',
    send: {
      kind: 'first' as const,
      state: 'sent',
      reason: null,
      dueAt: null,
      sentAt: NOW,
      email: 'tom@example.com',
      version: 1,
      subject: '',
      body: '',
      bounceTarget: { kind: 'first' as const, version: 1 },
    },
  };
  expect(renderToStaticMarkup(<AutopilotStatus {...props} />)).toMatch(
    /<summary>More<\/summary>.*It bounced/,
  );
  expect(
    renderToStaticMarkup(
      <AutopilotStatus {...props} send={{ ...props.send, reason: 'bounced' }} />,
    ),
  ).toContain('Email bounced. Add a new address.');
});

it('shows a single sender warning with a Copy button', () => {
  const html = renderToStaticMarkup(
    <AutopilotCard
      providers={['google']}
      enabled
      sendMinute={540}
      connection={{
        provider: 'google',
        address: 'rep@company.example',
        status: 'connected',
        senderWarning:
          'Your email may land in spam. Ask whoever runs your company email to add: SPF and DMARC',
      }}
    />,
  );
  expect(html.match(/Your email may land in spam/g)).toHaveLength(1);
  expect(html).toContain('>Copy</button>');
});

it('keeps a bad address with the rep when only the saved one was corrected', () => {
  // The visitor's own mistyped address still wins until the rep taps the correction.
  const { upcoming, needs } = sortSends(
    [
      row({
        state: 'held',
        reason: 'check_email',
        due_at: null,
        to_email: 'tom@gmial.com',
        sessions: {
          prospect_name: 'Tom Smith',
          prospect_company: null,
          prospect_email: 'tom@gmail.com',
        },
      }),
    ],
    NOW,
  );
  expect(upcoming).toEqual([]);
  expect(needs).toMatchObject([{ reason: 'check_email', email: 'tom@gmial.com' }]);
});

it('shows checking rows in Going out with no send actions, even with a signed-out mailbox', () => {
  const sends = sortSends(
    [
      row({ state: 'held', reason: 'checking', due_at: null }),
      row({
        state: 'held',
        reason: 'no_email',
        due_at: null,
        sessions: {
          prospect_name: 'Tom Smith',
          prospect_company: null,
          prospect_email: 'tom@gmail.com',
        },
      }),
    ],
    NOW,
  );
  const view = {
    settings: { ...on, sendMinute: 540, approvedCount: 3 },
    connection: null,
    results: null,
    ...reallyGoing(sends, on, null),
  };
  expect(view.upcoming).toHaveLength(2);
  expect(view.needs).toEqual([]);
  const html = renderToStaticMarkup(<AutopilotLists view={view} now={NOW} timeZone="UTC" />);
  expect(html).toMatch(/Going out.*>Checking<.*>Checking</);
  expect(html).not.toMatch(/Needs you|Nothing waiting to go|Send now|Send all|<button/);
  expect(goingOut(view.upcoming, NOW, 'UTC')).toBe('Checking');
});

it('projects manual channels only for a first email hold with a usable contact', async () => {
  const url = 'https://www.linkedin.com/in/made-up-qr-lead';
  const held = { state: 'held', reason: 'no_email', to_email: null };
  testData.profile = { status: 'done', profile_name: 'Someone Else', url };
  testData.sends = [
    row({ ...held, session_id: 'qr', sessions: { prospect_name: null, linkedin_url: url } }),
    row({
      ...held,
      session_id: 'mismatch',
      sessions: { prospect_name: 'Tom Smith', linkedin_url: url },
    }),
    row({
      ...held,
      session_id: 'phone',
      sessions: { prospect_name: null, prospect_phone: '+447700900123' },
    }),
    row({
      ...held,
      session_id: 'nudge',
      kind: 'nudge',
      sessions: { prospect_name: null, linkedin_url: url },
    }),
  ];
  const { needs } = await listSends('fake-rep', NOW);
  expect(needs.map(({ sessionId, manualChannel }) => [sessionId, manualChannel])).toEqual([
    ['qr', 'linkedin'],
    ['mismatch', undefined],
    ['phone', 'whatsapp'],
    ['nudge', undefined],
  ]);
});

it('takes a LinkedIn-only row directly to Follow up', () => {
  const { upcoming, needs } = sortSends(
    [
      row({
        session_id: 'qr',
        state: 'held',
        reason: 'no_email',
        to_email: null,
      }),
    ],
    NOW,
  );
  const view = {
    settings: { ...on, sendMinute: 540, approvedCount: 3 },
    connection: null,
    results: null,
    upcoming,
    needs: needs.map((need) => ({ ...need, manualChannel: 'linkedin' as const })),
  };
  const html = renderToStaticMarkup(<AutopilotLists view={view} now={NOW} timeZone="UTC" />);
  expect(html).toMatch(
    /Needs you.*>LinkedIn only<.*href="\/sessions\/qr\/edit\?tab=follow"[^>]*>Open</,
  );
  expect(html).not.toContain('Add email');
});
