import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The screens and actions around lib/db/team.ts. Its rules are proven in tests/integration/teams.test.ts. */
const m = vi.hoisted(() => ({
  env: {
    TEAMS_ENABLED: true,
    AUTOPILOT_ENABLED: true,
    STAFF_EMAILS: [] as string[],
    NEXT_PUBLIC_APP_URL: 'https://app.example',
  },
  rep: { userId: 'u1', email: 'a@example.com', confirmedEmail: 'a@example.com' } as object | null,
  rpc: vi.fn(),
  limit: vi.fn(async () => ({ allowed: true })),
  configured: true,
  send: vi.fn(async (): Promise<string> => 'sent'),
}));
vi.mock('@/lib/env', () => ({ env: m.env }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => m.rep, requireRep: async () => m.rep }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: m.rpc,
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    }),
  }),
}));
vi.mock('@/lib/email/mailer', () => ({
  emailConfigured: () => m.configured,
  sendEmail: m.send,
}));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: m.limit,
  clientIp: () => '1.2.3.4',
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/app/(auth)/actions', () => ({ signOutAction: vi.fn() }));
vi.mock('@/app/(app)/page-slide', () => ({
  PageSlide: ({ children }: { children: ReactNode }) => children,
}));

import EventReportPage from '@/app/(app)/events/team/[id]/page';
import { createLink, saveCost, turnOffLinks } from '@/app/(app)/events/team/[id]/actions';
import { sendInvite } from '@/app/(app)/settings/team/actions';
import { ShareReport } from '@/app/(app)/events/team/[id]/share-report';
import TeamPage from '@/app/(app)/settings/team/page';
import JoinPage from '@/app/join/[token]/page';
import SharedReportPage from '@/app/report/[token]/page';
import { emailMayUseApp } from '@/lib/auth/approval';
import { invitePath } from '@/lib/auth/safe-next';
import {
  costPerMeeting,
  lacksContact,
  teamReport,
  teamReportSchema,
} from '@/lib/domain/team-report';
import { parseCost } from '@/lib/domain/stand-cost';
import { needsContact } from '@/lib/rep/recovery';
import { removeFromTeam } from '@/lib/db/team';
import { teamInviteEmail } from '@/lib/email/team-invite';

const id = '00000000-0000-4000-8000-000000000001';
const token = 'a'.repeat(43);
const lead = (over: object = {}) => ({
  user_id: 'u1',
  reach: true,
  sent: false,
  booked: false,
  closed: false,
  topics: ['Late deliveries'],
  event_topics: [],
  other: false,
  known: true,
  waiting: false,
  ...over,
});
const report = (over: object = {}) => ({
  name: 'معرض المعدات',
  date: '2026-12-20',
  stand_cost: null,
  currency: 'GBP',
  links: 0,
  members: [
    { id: 'u2', name: 'Zoë Quill', left: false, mailbox_off: true },
    { id: 'u1', name: 'Ana Birch', left: false, mailbox_off: false },
  ],
  leads: [lead()],
  ...over,
});
/** Answers each database function by name; an Error is returned the way PostgREST returns one. */
function answers(map: Record<string, unknown>) {
  m.rpc.mockImplementation(async (name: string) => {
    const value = map[name];
    return value instanceof Error
      ? { data: null, error: { message: value.message } }
      : { data: value ?? null, error: null };
  });
}
const props = (params: object, query: object = {}) =>
  ({ params: Promise.resolve(params), searchParams: Promise.resolve(query) }) as never;
const html = async (page: Promise<ReactNode>) => renderToStaticMarkup(<>{await page}</>);
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

beforeEach(() => {
  m.env.TEAMS_ENABLED = true;
  m.rep = { userId: 'u1', email: 'a@example.com', confirmedEmail: 'a@example.com' };
  m.configured = true;
  m.rpc.mockReset();
  m.send.mockClear();
  m.limit.mockResolvedValue({ allowed: true });
});

describe('with TEAMS_ENABLED off', () => {
  it('has no team page, report, link or invite, and asks the database nothing', async () => {
    m.env.TEAMS_ENABLED = false;
    await expect(TeamPage(props({}))).rejects.toThrow('NOT_FOUND');
    await expect(EventReportPage(props({ id }))).rejects.toThrow('NOT_FOUND');
    await expect(SharedReportPage(props({ token }))).rejects.toThrow('NOT_FOUND');
    await expect(JoinPage(props({ token }))).rejects.toThrow('NOT_FOUND');
    await expect(sendInvite({}, form({ email: 'b@example.com', role: 'rep' }))).rejects.toThrow(
      'NOT_FOUND',
    );
    expect(await emailMayUseApp('b@example.com')).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe('the numbers', () => {
  const build = (over: object = {}) => teamReport(teamReportSchema.parse(report(over)));

  it('lists reps A to Z whatever they booked', () => {
    const result = build({
      leads: [lead({ user_id: 'u2', booked: true }), lead({ user_id: 'u2' })],
    });
    expect(result.members.map((member) => [member.name, member.booked])).toEqual([
      ['Ana Birch', 0],
      ['Zoë Quill', 1],
    ]);
    expect(result.needs.mailboxOff).toEqual(['Zoë']);
  });

  it('asks for a contact exactly where People does', () => {
    for (const known of [true, false])
      for (const reach of [true, false])
        for (const closed of [true, false])
          for (const booked of [true, false])
            expect([
              known,
              reach,
              closed,
              booked,
              lacksContact({ known, reach, closed, booked }),
            ]).toEqual([
              known,
              reach,
              closed,
              booked,
              needsContact({
                prospect_name: known ? 'Sam' : null,
                prospect_company: null,
                memorable_info: null,
                custom_problems: null,
                problems: [],
                linkedin_url: null,
                prospect_email: reach ? 'sam@example.com' : null,
                prospect_phone: null,
                prospect_submitted_email: null,
                prospect_submitted_phone: null,
                followup_outcome: closed ? 'dropped' : null,
                bookings: booked ? [{ status: 'confirmed' }] : [],
              }),
            ]);
  });

  it('counts one topic once, however reps spell it', () => {
    const result = build({
      leads: [lead(), lead({ topics: ['late deliveries'] }), lead({ topics: [], other: true })],
    });
    expect(result.topics).toEqual([{ name: 'Late deliveries', count: 2 }]);
    expect(result.otherTopics).toBe(1);
  });

  it('never shows a cost per meeting of 0 or infinity', () => {
    expect(costPerMeeting(null, 3, 'GBP')).toBeNull();
    expect(costPerMeeting(0, 3, 'GBP')).toBeNull();
    expect(costPerMeeting(4500, 0, 'GBP')).toBeNull();
    expect(costPerMeeting(4500, 4, 'GBP')).toBe('£1,125');
    expect(costPerMeeting(100, 3, 'GBP')).toBe('£33.33');
    expect(costPerMeeting(0.01, 3, 'GBP')).toBe('<£0.01');
    expect(costPerMeeting(0.5, 1, 'JPY')).toBe('<JP¥1');
  });

  it('reads the amounts people type', () => {
    expect(['', '4500', '12,500', '12 500', '99.50', '99,50'].map(parseCost)).toEqual([
      null,
      4500,
      12500,
      12500,
      99.5,
      99.5,
    ]);
    expect(['0', '-5', 'abc', '12.500', '1e9'].map(parseCost)).toEqual(Array(5).fill(undefined));
  });
});

describe('the event report', () => {
  it('shows the numbers, a dash for the cost, and the note about Booked', async () => {
    answers({ team_report: report(), team_events_for: [] });
    const page = await html(EventReportPage(props({ id })));
    for (const text of ['Can reach', 'Followed up', 'Early numbers', 'marked themselves', '–'])
      expect(page).toContain(text);
    expect(page.indexOf('Ana Birch')).toBeLessThan(page.indexOf('Zoë Quill'));
    expect(page).toContain('Zoë&#x27;s mailbox is disconnected');
    expect(page).not.toMatch(/revenue|ROI|£0|Infinity|NaN|x@example/);
  });

  it('hides Needs a hand when nobody does, and says when nobody was saved', async () => {
    answers({ team_report: report({ leads: [], members: [] }), team_events_for: [] });
    const page = await html(EventReportPage(props({ id })));
    expect(page).toContain('No one saved yet');
    expect(page).not.toContain('Needs a hand');
    expect(page).not.toContain('Early numbers');
  });

  it('says it could not load, with no numbers', async () => {
    answers({ team_report: new Error('timeout'), team_events_for: [] });
    const page = await html(EventReportPage(props({ id })));
    expect(page).toContain('Couldn’t load');
    expect(page).toContain('Try again');
    expect(page).not.toContain('<dd>');
  });

  it('shows the exact topics before offering them, off, and sends nothing unasked', async () => {
    const page = renderToStaticMarkup(
      <ShareReport id={id} live={0} topics={[{ name: 'Late deliveries', count: 2 }]} />,
    );
    expect(page.indexOf('Late deliveries')).toBeLessThan(page.indexOf('Include topics'));
    expect(page).toContain('<strong>Off</strong>');
    expect(page).not.toContain('checked');
    answers({ team_report_share: '2027-01-24T00:00:00Z' });
    await createLink(id, []);
    expect(m.rpc).toHaveBeenCalledWith(
      'team_report_share',
      expect.objectContaining({ p_topics: [] }),
    );
  });

  it('tries again when a lead changed card between the read and the lock', async () => {
    const busy = { data: null, error: { code: '40001', message: 'session_card_changed' } };
    m.rpc.mockResolvedValueOnce(busy).mockResolvedValueOnce({ data: true, error: null });
    expect(await removeFromTeam('u1', 'u2')).toBe(true);
    m.rpc.mockReset().mockResolvedValue(busy);
    await expect(removeFromTeam('u1', 'u2')).rejects.toThrow('session_card_changed');
    expect(m.rpc).toHaveBeenCalledTimes(3);
  });

  it('is a 404 for a rep, and for a malformed id', async () => {
    answers({ team_report: new Error('team_forbidden') });
    await expect(EventReportPage(props({ id }))).rejects.toThrow('NOT_FOUND');
    await expect(EventReportPage(props({ id: 'x' }))).rejects.toThrow('NOT_FOUND');
  });

  it('keeps what was typed when a cost is not an amount, and never claims a link is off', async () => {
    expect(await saveCost(id, {}, form({ cost: '0', currency: 'EUR' }))).toMatchObject({
      cost: '0',
      currency: 'EUR',
      error: expect.any(String),
    });
    expect(m.rpc).not.toHaveBeenCalled();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answers({ team_report_unshare: new Error('timeout') });
    expect((await turnOffLinks(id)).error).toContain('still works');
  });
});

describe('the shared page', () => {
  const shared = {
    name: 'Expo',
    currency: 'GBP',
    met: 12,
    reach: 9,
    sent: 5,
    booked: 4,
    cost_per_meeting: 1125,
    topics: [],
  };

  it('shows results and the cost of one meeting, never the total', async () => {
    answers({ team_report_open: shared });
    const page = await html(SharedReportPage(props({ token })));
    expect(page).toContain('£1,125');
    expect(page).not.toMatch(/Stand cost|What they asked about/);
    answers({ team_report_open: { ...shared, topics: [{ name: 'Late deliveries', count: 2 }] } });
    expect(await html(SharedReportPage(props({ token })))).toContain('Late deliveries');
  });

  it('shows nothing at all when it is handed a field it does not know', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answers({ team_report_open: { ...shared, stand_cost: 4500 } });
    const page = await html(SharedReportPage(props({ token })));
    expect(page).toContain('Couldn’t load');
    expect(page).not.toContain('4500');
  });

  it('is a 404 when revoked, expired or malformed, and slows down a flood', async () => {
    answers({ team_report_open: null });
    await expect(SharedReportPage(props({ token }))).rejects.toThrow('NOT_FOUND');
    m.rpc.mockClear();
    await expect(SharedReportPage(props({ token: 'short' }))).rejects.toThrow('NOT_FOUND');
    m.limit.mockResolvedValue({ allowed: false });
    expect(await html(SharedReportPage(props({ token })))).toContain('Try again in a minute');
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe('joining', () => {
  it('says what managers will and will not see before the button', async () => {
    answers({
      team_invite_preview: { status: 'ok', team: 'Example Fleet', role: 'rep', inviter: 'Mona' },
    });
    const page = await html(JoinPage(props({ token })));
    expect(page.indexOf('Managers will not see')).toBeGreaterThan(0);
    expect(page.indexOf('Managers will not see')).toBeLessThan(page.indexOf('Join team</button>'));
  });

  it('never names the team to another address', async () => {
    answers({ team_invite_preview: { status: 'wrong_email' } });
    expect(await html(JoinPage(props({ token })))).toContain('Different email');
    m.rep = null;
    await expect(JoinPage(props({ token }))).rejects.toThrow(
      `REDIRECT:/sign-in?next=/join/${token}`,
    );
  });

  it('lets an invited address create an account, and fails closed', async () => {
    answers({ team_email_allowed: true });
    expect(await emailMayUseApp('B@example.com')).toBe(true);
    expect(m.rpc).toHaveBeenCalledWith('team_email_allowed', {
      p_email: 'b@example.com',
      p_invited: true,
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answers({ team_email_allowed: new Error('down') });
    expect(await emailMayUseApp('b@example.com')).toBeNull();
  });

  it('carries only a team invite through sign-up', () => {
    expect(invitePath(`/join/${token}`)).toBe(`/join/${token}`);
    for (const bad of ['/dashboard', `//join/${token}`, `/join/${token}/x`, `/join/a?b`, null])
      expect(invitePath(bad)).toBeUndefined();
  });
});

describe('inviting', () => {
  const team = { name: 'Example Fleet', role: 'manager', members: [], invites: [] };
  const invite = () => sendInvite({}, form({ email: ' B@Example.com ', role: 'rep' }));

  it('emails the link, and stores only its hash', async () => {
    answers({ team_mine: team, team_invite: id });
    expect(await invite()).toEqual({ sentTo: 'b@example.com' });
    const [mail] = m.send.mock.calls[0] as unknown as [{ to: string; text: string }];
    const sent = /\/join\/([\w-]{43})/.exec(mail.text)![1]!;
    expect(mail.to).toBe('b@example.com');
    expect(JSON.stringify(m.rpc.mock.calls)).not.toContain(sent);
  });

  it('hands over the link when no email went out', async () => {
    answers({ team_mine: team, team_invite: id });
    m.configured = false;
    expect((await invite()).link).toMatch(/^https:\/\/app\.example\/join\/[\w-]{43}$/);
  });

  it('escapes the team name', () => {
    const mail = teamInviteEmail({ team: '<b>A</b>\nB', url: 'https://app.example/join/x' });
    expect(mail.html).toContain('&lt;b&gt;A&lt;/b&gt; B');
    expect(mail.subject).not.toContain('\n');
  });
});

describe('the team page', () => {
  const team = (role: string) => ({
    name: 'Example Fleet',
    role,
    members: [
      { id: 'u2', name: 'Zoë', role: 'rep' },
      { id: 'u1', name: null, role },
      { id: 'u3', name: 'Ana', role: 'manager' },
    ],
    invites: [],
  });

  it('gives a rep the list and Leave, and a manager invites too', async () => {
    answers({ team_mine: team('rep'), team_events_for: [] });
    const rep = await html(TeamPage(props({})));
    expect(rep.indexOf('Ana')).toBeLessThan(rep.indexOf('Zoë'));
    expect(rep).toContain('Leave team');
    expect(rep).not.toMatch(/Send invite|Remove/);
    answers({ team_mine: team('manager'), team_events_for: [] });
    const manager = await html(TeamPage(props({})));
    expect(manager).toContain('Send invite');
    expect(manager.match(/Remove</g)).toHaveLength(2);
  });

  it('is a 404 for someone on no team', async () => {
    answers({ team_mine: null });
    await expect(TeamPage(props({}))).rejects.toThrow('NOT_FOUND');
  });
});
