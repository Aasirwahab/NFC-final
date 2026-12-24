import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Components are called as plain functions with hooks replaced, so each test drives the tree
// tap by tap. Effects never run here: nothing in these tests depends on them.
const m = vi.hoisted(() => ({
  states: [] as unknown[],
  refs: [] as unknown[],
  index: 0,
  refIndex: 0,
  send: vi.fn(),
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffectEvent: (fn: unknown) => fn,
  useEffect: () => undefined,
  useLayoutEffect: () => undefined,
  useContext: () => 'follow',
  useState: (initial: unknown) => {
    const i = m.index++;
    if (!(i in m.states)) m.states[i] = initial;
    return [
      m.states[i],
      (value: unknown) => {
        m.states[i] =
          typeof value === 'function' ? (value as (v: unknown) => unknown)(m.states[i]) : value;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const i = m.refIndex++;
    return (m.refs[i] ??= { current: initial });
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/lib/http/client', async (original) => ({
  ...(await original<typeof import('@/lib/http/client')>()),
  apiSend: m.send,
}));

import { Composer } from '@/app/(app)/sessions/[id]/edit/composer';
import { mailSubject, ReachBy, withEdits } from '@/app/(app)/sessions/[id]/edit/reach-by';
import { ApiError } from '@/lib/http/client';
import { DEFAULT_FOLLOWUP_PREFS } from '@/lib/domain/followup-prefs';
import { reachOptions } from '@/lib/domain/reach-by';
import type { RequestChannel } from '@/lib/domain/prospect-requests-view';
import type { ComposerChannel } from '@/lib/followup/composer';
import type { ReachTarget } from '@/lib/rep/reach';

type Node = {
  type?: unknown;
  key?: unknown;
  props?: Record<string, unknown> & { children?: unknown };
};
function findAll(node: unknown, match: (n: Node) => boolean, out: Node[] = []): Node[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, match, out);
    return out;
  }
  const n = node as Node;
  if (match(n)) out.push(n);
  findAll(n.props?.children, match, out);
  return out;
}
const find = (node: unknown, match: (n: Node) => boolean) => findAll(node, match)[0];
const tap = (node: unknown, label: string) =>
  (find(node, (n) => n.type === 'button' && n.props?.children === label)?.props?.onClick as
    (() => void) | undefined)!();
const enter = (el: Node | undefined, value: string) =>
  (el!.props!.onChange as (e: { target: { value: string } }) => void)({ target: { value } });
const textarea = (node: unknown) => find(node, (n) => n.type === 'textarea');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let data: Map<string, string>;
beforeEach(() => {
  m.states = [];
  m.refs = [];
  m.send.mockReset();
  data = new Map();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

// ---- Composer (v0.4) ----

const contacts = {
  email: 'sam@example.com',
  whatsapp: '447700900123',
  sms: '+447700900123',
  linkedin: 'https://www.linkedin.com/in/sam',
};
const ai = Object.fromEntries(
  (['email', 'whatsapp', 'sms', 'linkedin'] as const).map((c) => [
    c,
    { body: 'Hello Sam', subject: c === 'email' ? 'Good to meet you' : null, versionId: 'v1' },
  ]),
) as Record<ComposerChannel, { body: string; subject: string | null; versionId: string }>;
const props: Parameters<typeof Composer>[0] = {
  sessionId: 's',
  first: 'Sam',
  contacts,
  initialChannel: 'email',
  ai,
  pinned: null,
  point: null,
  state: { latest: {}, pending: null, reminder: null, history: [] },
  closed: null,
  request: null,
  timeZone: 'UTC',
};
function composer(over: Partial<typeof props> = {}) {
  m.index = 0;
  m.refIndex = 0;
  return Composer({ ...props, ...over });
}
const subjectBox = (node: unknown) =>
  find(node, (n) => n.type === 'input' && typeof n.props?.maxLength === 'number');
const channelRadios = (node: unknown) =>
  findAll(node, (n) => n.type === 'input' && n.props?.name === 'composer-channel');

it('customises the suggested body and subject, then saves them as the rep’s own version', async () => {
  tap(composer(), 'Edit this draft');
  expect(textarea(composer())!.props!.value).toBe('Hello Sam');
  expect(subjectBox(composer())!.props!.value).toBe('Good to meet you');
  enter(subjectBox(composer()), 'Following up from the expo');
  enter(textarea(composer()), 'Hello Sam, edited by me');
  // Editing sends nothing and saves nothing to the server.
  expect(m.send).not.toHaveBeenCalled();
  expect(data.get('followup-own:s:email')).toContain('Following up from the expo');

  m.send.mockResolvedValueOnce({ version: 'own-9' }).mockResolvedValueOnce({ contacts, ask: null });
  tap(composer(), 'Get Email ready');
  await tick();
  expect(m.send.mock.calls[0]![2]).toEqual({
    action: 'own',
    channel: 'email',
    body: 'Hello Sam, edited by me',
    subject: 'Following up from the expo',
  });
  expect(m.send.mock.calls[1]![2]).toEqual({
    action: 'handoff',
    versionId: 'own-9',
    expectedAsk: null,
  });
  // Ready, not sent: the rep still has to tap to open their own app.
  expect(m.send).toHaveBeenCalledTimes(2);
  const open = find(composer(), (n) => n.type === 'button' && n.props?.children === 'Open email');
  expect(open).toBeDefined();
});

it('keeps saved words when switching channel and back', async () => {
  data.set('followup-own:s:whatsapp', JSON.stringify({ body: 'WhatsApp words', subject: '' }));
  tap(composer({ initialChannel: 'sms' }), 'My own words');
  enter(textarea(composer({ initialChannel: 'sms' })), 'SMS words');
  m.send.mockResolvedValueOnce({ version: 'own-1' }).mockResolvedValueOnce({ contacts, ask: null });
  tap(composer({ initialChannel: 'sms' }), 'Get Text ready');
  await tick();
  // Saved on the server, so the tab copy was cleared: a switch must not lose it.
  expect(data.has('followup-own:s:sms')).toBe(false);

  enter(channelRadios(composer({ initialChannel: 'sms' }))[1], '');
  expect(textarea(composer({ initialChannel: 'sms' }))!.props!.value).toBe('WhatsApp words');
  enter(channelRadios(composer({ initialChannel: 'sms' }))[2], '');
  expect(textarea(composer({ initialChannel: 'sms' }))!.props!.value).toBe('SMS words');
});

it('keeps the words on screen and in the tab when saving fails', async () => {
  tap(composer({ initialChannel: 'sms' }), 'My own words');
  enter(textarea(composer({ initialChannel: 'sms' })), 'Keep me');
  m.send.mockRejectedValueOnce(new ApiError(500, 'boom'));
  tap(composer({ initialChannel: 'sms' }), 'Get Text ready');
  await tick();
  expect(textarea(composer({ initialChannel: 'sms' }))!.props!.value).toBe('Keep me');
  expect(data.get('followup-own:s:sms')).toContain('Keep me');
  expect(m.states).toContain('Could not save. Try again.');
});

// ---- Reach by (v0.3 dock) ----

it('rebuilds only the query of the server link, every part encoded', () => {
  const href = 'mailto:mei@example.com?subject=Good%20to%20meet%20you&body=Hi';
  expect(withEdits('text', 'sms:+441234567890', 'Time & date?', '')).toBe(
    'sms:+441234567890?body=Time%20%26%20date%3F',
  );
  expect(mailSubject(href)).toBe('Good to meet you');
  expect(mailSubject('mailto:mei@example.com')).toBe('');
  expect(withEdits('email', href, 'A & B?cc=x', 'Hi #1')).toBe(
    'mailto:mei@example.com?subject=Hi%20%231&body=A%20%26%20B%3Fcc%3Dx',
  );
  expect(withEdits('whatsapp', 'https://wa.me/447700900123?text=Hi', 'Yo & co', '')).toBe(
    'https://wa.me/447700900123?text=Yo%20%26%20co',
  );
  expect(withEdits('linkedin', 'https://www.linkedin.com/in/mei', 'x', '')).toBe(
    'https://www.linkedin.com/in/mei',
  );
});

const targets: Record<RequestChannel, ReachTarget> = {
  linkedin: { href: 'https://www.linkedin.com/in/mei', text: 'Hi Mei' },
  whatsapp: { href: 'https://wa.me/447700900123?text=Hi', text: 'Hi' },
  email: { href: 'mailto:mei@example.com?subject=Good%20to%20meet%20you&body=Hi', text: 'Hi' },
  call: { href: null, text: null },
  text: { href: null, text: null },
};
function dock(initial: RequestChannel) {
  m.index = 0;
  m.refIndex = 0;
  return ReachBy({
    sessionId: 's1',
    first: 'Mei',
    initial,
    request: null,
    options: reachOptions(DEFAULT_FOLLOWUP_PREFS, null, 'Mei'),
    targets,
    shareText: 'Hi',
    metInPerson: false,
  });
}
const mailLink = (node: unknown) =>
  find(node, (n) => n.type === 'a' && String(n.props?.href).startsWith('mailto:'))?.props?.href;

it('lets the rep edit the email subject and body before opening their mail app', () => {
  expect(mailLink(dock('email'))).toBe(targets.email.href);
  const subject = find(dock('email'), (n) => n.props?.['aria-label'] === 'Email subject');
  expect(subject!.props!.value).toBe('Good to meet you');
  enter(subject, 'Thanks, Mei');
  enter(textarea(dock('email')), 'Hi & thanks?');
  expect(mailLink(dock('email'))).toBe(
    `mailto:mei@example.com?subject=${encodeURIComponent('Thanks, Mei')}&body=${encodeURIComponent('Hi & thanks?')}`,
  );
  expect(data.get('reach-draft:s1')).toContain('Hi & thanks?');
  // Nothing is sent or recorded by editing.
  expect(m.send).not.toHaveBeenCalled();
});

const reachRadio = (node: unknown, channel: RequestChannel) =>
  find(
    find(node, (n) => n.type === 'label' && n.key === channel),
    (n) => n.type === 'input' && n.props?.name === 'reach-by',
  );

it('keeps an edited draft when the rep switches channel and back', () => {
  m.send.mockResolvedValue({ ok: true });
  enter(textarea(dock('whatsapp')), 'My WhatsApp words');
  enter(reachRadio(dock('whatsapp'), 'email'), '');
  expect(textarea(dock('whatsapp'))!.props!.value).toBe('Hi');
  enter(reachRadio(dock('whatsapp'), 'whatsapp'), '');
  expect(textarea(dock('whatsapp'))!.props!.value).toBe('My WhatsApp words');
  expect(data.get('reach-draft:s1')).toContain('My WhatsApp words');
  // Only the channel choice was saved; nothing was sent.
  for (const call of m.send.mock.calls) expect(String(call[0])).toMatch(/\/channel$/);
});
