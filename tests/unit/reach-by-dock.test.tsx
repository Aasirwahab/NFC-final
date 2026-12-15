import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

// ReachBy's useState calls in order: override, sent, notes, doneFor, busy, error, warn, seenKey.
// A test seeds the ones it needs by position; the rest use real state.
const seeds = vi.hoisted(() => ({ byCall: {} as Record<number, unknown>, calls: 0 }));
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const at = ++seeds.calls;
      const seeded = at in seeds.byCall;
      return react.useState(seeded ? seeds.byCall[at] : initial);
    },
  };
});

import { ReachBy } from '@/app/(app)/sessions/[id]/edit/reach-by';
import { DEFAULT_FOLLOWUP_PREFS } from '@/lib/domain/followup-prefs';
import { reachOptions } from '@/lib/domain/reach-by';
import type { RequestChannel } from '@/lib/domain/prospect-requests-view';
import type { ReachTarget } from '@/lib/rep/reach';

const targets: Record<RequestChannel, ReachTarget> = {
  linkedin: { href: 'https://www.linkedin.com/in/mei', text: 'Hi Mei' },
  whatsapp: { href: 'https://wa.me/447700900123?text=Hi', text: 'Hi' },
  email: { href: 'mailto:mei@example.com', text: 'Hi' },
  call: { href: null, text: null },
  text: { href: null, text: null },
};
const ask: { id: string; channel: RequestChannel; contact: string } = {
  id: 'r1',
  channel: 'whatsapp',
  contact: '+447700900123',
};

function dock(props: {
  initial?: RequestChannel | null;
  request?: typeof ask | null;
  metInPerson?: boolean;
}) {
  const request = props.request ?? null;
  return renderToStaticMarkup(
    <ReachBy
      sessionId="s1"
      first="Mei"
      initial={props.initial ?? 'linkedin'}
      request={request}
      options={reachOptions(DEFAULT_FOLLOWUP_PREFS, request?.channel ?? null, 'Mei')}
      targets={targets}
      shareText="Hi"
      metInPerson={props.metInPerson ?? false}
    />,
  );
}

it('met in person with nothing asked shows nothing to send', () => {
  const html = dock({ metInPerson: true });
  expect(html).toContain('Met in person. Nothing to send.');
  expect(html).not.toContain('Copy draft');
});

it('met in person does not hide an open ask: the action for the asked channel stays', () => {
  const html = dock({ metInPerson: true, request: ask, initial: 'whatsapp' });
  expect(html).not.toContain('Nothing to send.</p>');
  // An open ask renders a button (rechecked on tap), not a bare link to a cached destination.
  expect(html).toMatch(/<button[^>]*>Open WhatsApp<\/button>/);
  expect(html).not.toContain('href="https://wa.me');
});

it('without an ask the action is a plain link, with no recheck to make', () => {
  expect(dock({ initial: 'whatsapp' })).toContain('href="https://wa.me');
});

it('shows the channel the server now says, not the one it first rendered with', () => {
  expect(dock({ initial: 'linkedin' })).toContain('Reach by LinkedIn');
  expect(dock({ initial: 'email', request: { ...ask, id: 'r2', channel: 'email' } })).toContain(
    'Reach by Email',
  );
});

function seeded(byCall: Record<number, unknown>, props: Parameters<typeof dock>[0]) {
  seeds.byCall = byCall;
  seeds.calls = 0;
  try {
    return dock(props);
  } finally {
    seeds.byCall = {};
  }
}

it('still confirms Marked as sent on a lead already met in person, once the ask has closed', () => {
  const html = seeded({ 2: '' }, { metInPerson: true });
  expect(html).toContain('Marked as sent. Met in person.');
  expect(html).not.toContain('Met in person. Nothing to send.');
});

it('arms Mark as sent only for the ask and channel the action was taken for', () => {
  const props = { request: ask, initial: 'whatsapp' as const };
  const armed = seeded({ 4: { key: 'r1|whatsapp', kind: 'opened' } }, props);
  expect(armed).toContain('Mark as sent');
  // A late answer for the earlier ask r0 (or another channel) must not show the button for r1.
  expect(seeded({ 4: { key: 'r0|whatsapp', kind: 'opened' } }, props)).not.toContain(
    'Mark as sent',
  );
  expect(seeded({ 4: { key: 'r1|email', kind: 'opened' } }, props)).not.toContain('Mark as sent');
});

it('offers a retry that revalidates after a hand-off, and says Copied only after a real copy', () => {
  const props = { request: ask, initial: 'whatsapp' as const };
  expect(seeded({ 4: { key: 'r1|whatsapp', kind: 'opened' } }, props)).toContain(
    'Did it open? Try again.',
  );
  const linkedin = {
    request: { ...ask, channel: 'linkedin' as const },
    initial: 'linkedin' as const,
  };
  // With an ask the retry is a button (no live href to long-press), fresh or not.
  const opened = seeded({ 4: { key: 'r1|linkedin', kind: 'opened' }, 5: 'r1|linkedin' }, linkedin);
  expect(opened).toMatch(/<button[^>]*>Did it open\? Try again\.<\/button>/);
  expect(opened).not.toContain('Draft copied.');
  expect(opened).not.toMatch(/Opened\./);
  expect(opened).not.toContain('target="_blank"');
  expect(seeded({ 4: { key: 'r1|linkedin', kind: 'copied' } }, linkedin)).toContain(
    'Draft copied. Paste it in LinkedIn, then tap Mark as sent.',
  );
});
