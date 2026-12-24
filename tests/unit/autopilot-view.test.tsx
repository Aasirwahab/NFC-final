import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({}) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { AutopilotLists, foldMailbox, goingOut, resultLine } from '@/app/(app)/autopilot/lists';
import { clock, minuteOf, needCopy, whenLabel } from '@/lib/autopilot/copy';
import { HOLD_REASONS } from '@/lib/autopilot/types';
import { countResults, reallyGoing, sortSends, type AutopilotView } from '@/lib/autopilot/view';

const NOW = Date.parse('2027-01-11T20:00:00Z');
const NINE = '2027-01-12T09:00:00Z';
const row = (patch: object = {}) => ({
  session_id: crypto.randomUUID(),
  kind: 'first',
  state: 'planned',
  reason: null,
  due_at: NINE,
  version: 1,
  subject: 'Good to meet you',
  body: 'Hi Tom',
  sessions: { prospect_name: 'Tom Smith', prospect_company: null },
  ...patch,
});
const on = { enabled: true, paused: false };

describe('sorting', () => {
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
    expect(upcoming).toHaveLength(1);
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
  expect(html).toContain('>Approve</button>');
  expect(html).not.toContain('<b>Hi</b>');
});
