import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Same harness as followdesk.test.tsx: components run as plain functions with hooks replaced, so
// each test drives the tree tap by tap. Effects never run here.
const m = vi.hoisted(() => ({
  states: [] as unknown[],
  refs: [] as unknown[],
  index: 0,
  refIndex: 0,
  send: vi.fn(),
  recheck: vi.fn(),
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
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
vi.mock('@/lib/browser/request-recheck', () => ({ recheckRequest: m.recheck }));

import { Composer } from '@/app/(app)/sessions/[id]/edit/composer';
import { ReachBy } from '@/app/(app)/sessions/[id]/edit/reach-by';
import { DEFAULT_FOLLOWUP_PREFS } from '@/lib/domain/followup-prefs';
import { reachOptions } from '@/lib/domain/reach-by';
import type { RequestChannel } from '@/lib/domain/prospect-requests-view';
import { composerChannels, type ComposerChannel } from '@/lib/followup/composer';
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
/** A button or link whose own text (first child, or the whole child) is `label`. */
const labelled = (label: string) => (n: Node) =>
  (n.type === 'button' || n.type === 'a') &&
  (n.props?.children === label ||
    (Array.isArray(n.props?.children) && n.props.children[0] === label));
const control = (node: unknown, label: string) => find(node, labelled(label));
const tap = (node: unknown, label: string) =>
  (control(node, label)!.props!.onClick as () => void)();
const enter = (el: Node | undefined, value: string) =>
  (el!.props!.onChange as (e: { target: { value: string } }) => void)({ target: { value } });
const textarea = (node: unknown) => find(node, (n) => n.type === 'textarea');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

let data: Map<string, string>;
let win: { location: { href: string }; open: ReturnType<typeof vi.fn>; confirm: () => boolean };
beforeEach(() => {
  m.states = [];
  m.refs = [];
  m.send.mockReset();
  m.recheck.mockReset();
  data = new Map();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  win = { location: { href: '' }, open: vi.fn(), confirm: () => true };
  vi.stubGlobal('window', win);
});
afterEach(() => vi.unstubAllGlobals());

// ---- Composer: edits made while a hand-off is being prepared ----

const contacts = {
  email: 'sam@example.com',
  whatsapp: '447700900123',
  sms: '+447700900123',
  linkedin: 'https://www.linkedin.com/in/sam',
};
const ai = Object.fromEntries(
  composerChannels.map((c) => [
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
function composer() {
  m.index = 0;
  m.refIndex = 0;
  return Composer(props);
}
const subjectBox = (node: unknown) =>
  find(node, (n) => n.type === 'input' && typeof n.props?.maxLength === 'number');
const channelRadio = (node: unknown, c: ComposerChannel) =>
  findAll(node, (n) => n.type === 'input' && n.props?.name === 'composer-channel')[
    composerChannels.indexOf(c)
  ];

it('does not arm the hand-off for a message edited while it was being prepared', async () => {
  tap(composer(), 'Edit this draft');
  enter(subjectBox(composer()), 'Following up');
  enter(textarea(composer()), 'First words');

  const save = deferred<{ version: string }>();
  m.send.mockImplementationOnce(() => save.promise).mockResolvedValueOnce({ contacts });
  tap(composer(), 'Get Email ready');
  // The rep keeps typing while the first save is still in flight.
  enter(textarea(composer()), 'Second words');
  save.resolve({ version: 'own-1' });
  await tick();
  await tick();

  expect(m.send).toHaveBeenCalledTimes(2);
  expect(m.send.mock.calls[0]![2]).toMatchObject({ action: 'own', body: 'First words' });
  // The check answered for the old words: nothing opens for them.
  expect(control(composer(), 'Open email')).toBeUndefined();
  expect(control(composer(), 'Get Email ready')).toBeDefined();
  expect(textarea(composer())!.props!.value).toBe('Second words');

  // Preparing again saves what is on screen now, with the rep's subject kept.
  m.send.mockResolvedValueOnce({ version: 'own-2' }).mockResolvedValueOnce({ contacts });
  tap(composer(), 'Get Email ready');
  await tick();
  await tick();
  expect(m.send.mock.calls[2]![2]).toEqual({
    action: 'own',
    channel: 'email',
    body: 'Second words',
    subject: 'Following up',
  });
  expect(m.send.mock.calls[3]![2]).toEqual({ action: 'handoff', versionId: 'own-2' });
  expect(control(composer(), 'Open email')).toBeDefined();
});

it('drops a ready hand-off once the subject changes, and keeps the subject across channels', async () => {
  tap(composer(), 'Edit this draft');
  enter(subjectBox(composer()), 'Thanks, Sam');
  m.send.mockResolvedValueOnce({ version: 'own-1' }).mockResolvedValueOnce({ contacts });
  tap(composer(), 'Get Email ready');
  await tick();
  await tick();
  expect(control(composer(), 'Open email')).toBeDefined();

  enter(subjectBox(composer()), 'Thanks again, Sam');
  expect(control(composer(), 'Open email')).toBeUndefined();

  enter(channelRadio(composer(), 'sms'), '');
  expect(subjectBox(composer())).toBeUndefined();
  enter(channelRadio(composer(), 'email'), '');
  expect(subjectBox(composer())!.props!.value).toBe('Thanks again, Sam');
  expect(data.get('followup-own:s:email')).toContain('Thanks again, Sam');
});

// ---- Reach by: draft edits against a pending channel hand-off ----

const targets: Record<RequestChannel, ReachTarget> = {
  linkedin: { href: 'https://www.linkedin.com/in/mei', text: 'Hi Mei' },
  whatsapp: { href: 'https://wa.me/447700900123?text=Hi', text: 'Hi' },
  email: { href: 'mailto:mei@example.com?subject=Good%20to%20meet%20you&body=Hi', text: 'Hi' },
  call: { href: null, text: null },
  text: { href: null, text: null },
};
const ask = { id: 'r1', channel: 'email' as RequestChannel, contact: 'mei@example.com' };
function dock(initial: RequestChannel, request: typeof ask | null = null) {
  m.index = 0;
  m.refIndex = 0;
  return ReachBy({
    sessionId: 's1',
    first: 'Mei',
    initial,
    request,
    options: reachOptions(DEFAULT_FOLLOWUP_PREFS, null, 'Mei'),
    targets,
    shareText: 'Hi',
    metInPerson: false,
  });
}
const reachRadio = (node: unknown, channel: RequestChannel) =>
  find(
    find(node, (n) => n.type === 'label' && n.key === channel),
    (n) => n.type === 'input' && n.props?.name === 'reach-by',
  );
const emailSubject = (node: unknown) =>
  find(node, (n) => n.props?.['aria-label'] === 'Email subject');

it('never opens a draft the rep edited while the ask was being rechecked', async () => {
  const check = deferred<unknown>();
  m.recheck.mockImplementationOnce(() => check.promise);
  tap(dock('email', ask), 'Open email');
  enter(textarea(dock('email', ask)), 'New words');
  check.resolve({ id: 'r1' });
  await tick();
  expect(win.location.href).toBe('');
  expect(control(dock('email', ask), 'Mark as sent')).toBeUndefined();

  // The next tap opens exactly what is on screen, subject included.
  m.recheck.mockResolvedValueOnce({ id: 'r1' });
  tap(dock('email', ask), 'Open email');
  await tick();
  expect(win.location.href).toBe(
    `mailto:mei@example.com?subject=${encodeURIComponent('Good to meet you')}&body=${encodeURIComponent('New words')}`,
  );
  expect(control(dock('email', ask), 'Mark as sent')).toBeDefined();
});

it('keeps the edited email subject when another channel is marked sent', async () => {
  m.send.mockResolvedValue({ ok: true });
  enter(emailSubject(dock('email')), 'Thanks, Mei');
  enter(reachRadio(dock('email'), 'whatsapp'), '');
  enter(textarea(dock('email')), 'WhatsApp words');
  tap(dock('email'), 'Open WhatsApp');
  expect(control(dock('email'), 'Mark as sent')).toBeDefined();
  tap(dock('email'), 'Mark as sent');
  await tick();

  const saved = JSON.parse(data.get('reach-draft:s1') ?? 'null');
  expect(saved).toEqual({ notes: {}, subject: 'Thanks, Mei' });
  enter(reachRadio(dock('email'), 'email'), '');
  expect(emailSubject(dock('email'))!.props!.value).toBe('Thanks, Mei');
});
