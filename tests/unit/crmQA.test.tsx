import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Same harness as followdesk.test.tsx: components run as plain functions with hooks replaced, so
// each test drives the tree tap by tap. Tests that exercise visibility run the effects explicitly.
const m = vi.hoisted(() => ({
  states: [] as unknown[],
  refs: [] as unknown[],
  index: 0,
  refIndex: 0,
  send: vi.fn(),
  get: vi.fn(),
  refresh: vi.fn(),
  effects: [] as (() => void | (() => void))[],
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffectEvent: (fn: unknown) => fn,
  useEffect: (effect: () => void | (() => void)) => m.effects.push(effect),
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
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: m.refresh, push: vi.fn() }) }));
vi.mock('@/lib/http/client', async (original) => ({
  ...(await original<typeof import('@/lib/http/client')>()),
  apiSend: m.send,
  apiGet: m.get,
}));

import { Composer } from '@/app/(app)/sessions/[id]/edit/composer';
import { ReachBy } from '@/app/(app)/sessions/[id]/edit/reach-by';
import { ASK_CHANGED, CONTACT_CHECK_MS } from '@/app/(app)/sessions/[id]/edit/contact-check';
import { DEFAULT_FOLLOWUP_PREFS } from '@/lib/domain/followup-prefs';
import { reachOptions } from '@/lib/domain/reach-by';
import type { RequestChannel } from '@/lib/domain/prospect-requests-view';
import { composerChannels, type ComposerChannel } from '@/lib/followup/composer';
import type { ReachTarget } from '@/lib/rep/reach';
import { ApiError } from '@/lib/http/client';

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
let win: EventTarget & {
  location: { href: string; assign: (href: string) => void };
  open: ReturnType<typeof vi.fn>;
  confirm: () => boolean;
};
let page: EventTarget & { visibilityState: string };
let copy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  m.states = [];
  m.refs = [];
  m.send.mockReset();
  m.get.mockReset();
  m.refresh.mockClear();
  m.effects = [];
  data = new Map();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  win = Object.assign(new EventTarget(), {
    location: {
      href: '',
      assign(href: string) {
        this.href = href;
      },
    },
    open: vi.fn(),
    confirm: () => true,
  });
  copy = vi.fn().mockResolvedValue(undefined);
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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
function composer(overrides: Partial<typeof props> = {}) {
  m.index = 0;
  m.refIndex = 0;
  m.effects = [];
  return Composer({ ...props, ...overrides });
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
  m.send.mockImplementationOnce(() => save.promise).mockResolvedValueOnce({ contacts, ask: null });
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
  m.send.mockResolvedValueOnce({ version: 'own-2' }).mockResolvedValueOnce({ contacts, ask: null });
  tap(composer(), 'Get Email ready');
  await tick();
  await tick();
  expect(m.send.mock.calls[2]![2]).toEqual({
    action: 'own',
    channel: 'email',
    body: 'Second words',
    subject: 'Following up',
  });
  expect(m.send.mock.calls[3]![2]).toEqual({
    action: 'handoff',
    versionId: 'own-2',
    expectedAsk: null,
  });
  expect(control(composer(), 'Open email')).toBeDefined();
});

it('drops a ready hand-off once the subject changes, and keeps the subject across channels', async () => {
  tap(composer(), 'Edit this draft');
  enter(subjectBox(composer()), 'Thanks, Sam');
  m.send.mockResolvedValueOnce({ version: 'own-1' }).mockResolvedValueOnce({ contacts, ask: null });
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
  m.effects = [];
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
  m.get.mockImplementationOnce(() => check.promise);
  tap(dock('email', ask), 'Open email');
  enter(textarea(dock('email', ask)), 'New words');
  check.resolve({ requests: [ask] });
  await tick();
  expect(win.location.href).toBe('');
  expect(control(dock('email', ask), 'Mark as sent')).toBeUndefined();
  expect(
    find(dock('email', ask), (n) => n.type === 'a' && n.props?.href === targets.email.href),
  ).toBeUndefined();

  // A new check offers the current draft as a link for the next gesture.
  m.get.mockResolvedValueOnce({ requests: [ask] });
  tap(dock('email', ask), 'Open email');
  await tick();
  expect(win.location.href).toBe('');
  const link = find(dock('email', ask), (n) => n.type === 'a' && labelled('Open email')(n));
  expect(link?.props?.href).toBe(
    `mailto:mei@example.com?subject=${encodeURIComponent('Good to meet you')}&body=${encodeURIComponent('New words')}`,
  );
  const preventDefault = vi.fn();
  (link?.props?.onClick as (event: { preventDefault: () => void }) => void)({ preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();
  expect(control(dock('email', ask), 'Mark as sent')).toBeDefined();
});

const runEffects = () => {
  const cleanups = m.effects.map((effect) => effect());
  return () => cleanups.forEach((cleanup) => cleanup?.());
};

it.each([
  { label: 'withdrawn', requests: [] },
  { label: 'changed', requests: [{ ...ask, contact: 'changed@example.com' }] },
])('Reach by refuses a $label ask, even with a previously fresh check', async ({ requests }) => {
  m.get.mockResolvedValueOnce({ requests: [ask] }).mockResolvedValueOnce({ requests });
  dock('linkedin', ask);
  const cleanup = runEffects();
  await tick();
  page.dispatchEvent(new Event('visibilitychange'));
  tap(dock('linkedin', ask), 'Copy draft & open LinkedIn');
  await tick();
  expect(m.get).toHaveBeenCalledTimes(2);
  expect(m.get).toHaveBeenCalledWith('/api/requests?contact=s1');
  expect(m.refresh).toHaveBeenCalledOnce();
  expect(JSON.stringify(dock('linkedin', ask))).toContain(ASK_CHANGED);
  expect(win.open).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  cleanup();
});

it('Reach by checks on show and opens a fresh ask synchronously', async () => {
  m.get.mockResolvedValue({ requests: [ask] });
  dock('email', ask);
  const cleanup = runEffects();
  await tick();
  tap(dock('email', ask), 'Open email');
  expect(win.location.href).toBe(targets.email.href);
  expect(m.get).toHaveBeenCalledOnce();
  cleanup();
});

it('Reach by checks again for a different channel on the same ask', async () => {
  m.get.mockResolvedValue({ requests: [ask] });
  dock('email', ask);
  const leaveEmail = runEffects();
  await tick();
  enter(reachRadio(dock('email', ask), 'whatsapp'), '');
  leaveEmail();
  const check = deferred<{ requests: (typeof ask)[] }>();
  m.get.mockReturnValueOnce(check.promise);
  dock('email', ask);
  const leaveWhatsApp = runEffects();
  await tick();
  tap(dock('email', ask), 'Open WhatsApp');
  expect(m.get).toHaveBeenCalledTimes(2);
  expect(win.open).not.toHaveBeenCalled();
  check.resolve({ requests: [ask] });
  await tick();
  expect(win.open).not.toHaveBeenCalled();
  expect(
    find(dock('email', ask), (n) => n.type === 'a' && labelled('Open WhatsApp')(n))?.props?.href,
  ).toBe(targets.whatsapp.href);
  leaveWhatsApp();
});

it('Reach by needs another tap after the deadline passes, even before the timer runs', async () => {
  const time = vi.spyOn(Date, 'now').mockReturnValue(10);
  m.get.mockResolvedValue({ requests: [ask] });
  dock('email', ask);
  const cleanup = runEffects();
  await tick();
  time.mockReturnValue(10 + CONTACT_CHECK_MS);
  tap(dock('email', ask), 'Open email');
  await tick();
  expect(win.location.href).toBe('');
  expect(m.get).toHaveBeenCalledTimes(2);
  expect(
    find(dock('email', ask), (n) => n.type === 'a' && labelled('Open email')(n))?.props?.href,
  ).toBe(targets.email.href);
  cleanup();
});

it('Reach by sets opened when the blocked popup link is tapped', async () => {
  m.get.mockResolvedValue({ requests: [ask] });
  dock('whatsapp', ask);
  const cleanup = runEffects();
  await tick();
  tap(dock('whatsapp', ask), 'Open WhatsApp');
  expect(win.open).toHaveBeenCalledExactlyOnceWith(targets.whatsapp.href, '_blank');
  expect(control(dock('whatsapp', ask), 'Mark as sent')).toBeUndefined();
  const link = find(dock('whatsapp', ask), (n) => n.type === 'a' && labelled('Open WhatsApp')(n));
  const preventDefault = vi.fn();
  (link?.props?.onClick as (event: { preventDefault: () => void }) => void)({ preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();
  expect(control(dock('whatsapp', ask), 'Mark as sent')).toBeDefined();
  cleanup();
});

it.each([
  { label: 'withdrawn', currentAsk: null },
  { label: 'changed', currentAsk: { ...ask, contact: 'changed@example.com' } },
])('Composer refuses a $label ask when the page becomes visible', async ({ currentAsk }) => {
  const current = () => composer({ request: ask, initialChannel: 'linkedin' });
  const assigned = vi.fn();
  Object.assign(win.location, { assign: assigned });
  m.send
    .mockResolvedValueOnce({ contacts, ask })
    .mockResolvedValueOnce({ contacts, ask: currentAsk });
  tap(current(), 'Get LinkedIn ready');
  await tick();
  current();
  const cleanup = runEffects();
  page.dispatchEvent(new Event('visibilitychange'));
  tap(current(), 'Copy & open LinkedIn');
  await tick();
  expect(m.send).toHaveBeenCalledTimes(2);
  expect(m.refresh).toHaveBeenCalledOnce();
  expect(JSON.stringify(current())).toContain(ASK_CHANGED);
  expect(win.open).not.toHaveBeenCalled();
  expect(assigned).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  cleanup();
});

it('Composer sends the original ask for prepare and recording, and refreshes on rejection', async () => {
  const current = () => composer({ request: ask, initialChannel: 'email' });
  m.send
    .mockResolvedValueOnce({ contacts, ask })
    .mockRejectedValueOnce(new ApiError(409, 'ask_changed', 'ask_changed'));
  tap(current(), 'Get Email ready');
  await tick();
  tap(current(), 'Open email');
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  await tick();
  expect(m.send.mock.calls.map((call) => call[2])).toEqual([
    { action: 'handoff', versionId: 'v1', expectedAsk: ask },
    { action: 'event', kind: 'handed_off', versionId: 'v1', expectedAsk: ask },
  ]);
  expect(m.refresh).toHaveBeenCalledOnce();
  expect(JSON.stringify(current())).toContain(ASK_CHANGED);
  expect(JSON.stringify(current())).not.toContain('Did you send it');
});

it('Composer never becomes ready when prepare answers at the deadline', async () => {
  const time = vi.spyOn(Date, 'now').mockReturnValue(10);
  const response = deferred<unknown>();
  m.send.mockReturnValueOnce(response.promise);
  tap(composer(), 'Get Email ready');
  await tick();
  time.mockReturnValue(10 + CONTACT_CHECK_MS);
  response.resolve({ contacts, ask: null });
  await tick();
  expect(control(composer(), 'Open email')).toBeUndefined();
  expect(control(composer(), 'Get Email ready')).toBeDefined();
});

it('hides a stale fallback immediately on pageshow and checks again', async () => {
  const time = vi.spyOn(Date, 'now').mockReturnValue(10);
  const current = () => composer({ request: ask, initialChannel: 'linkedin' });
  const response = deferred<unknown>();
  m.send.mockResolvedValueOnce({ contacts, ask }).mockReturnValueOnce(response.promise);
  tap(current(), 'Get LinkedIn ready');
  await tick();
  current();
  const cleanup = runEffects();
  tap(current(), 'Copy & open LinkedIn');
  const fallback = () =>
    find(current(), (n) => n.type === 'a' && n.props?.href === contacts.linkedin);
  expect(fallback()).toBeDefined();
  time.mockReturnValue(10 + CONTACT_CHECK_MS);
  win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  expect(fallback()).toBeUndefined();
  expect(m.send).toHaveBeenCalledTimes(2);
  response.resolve({ contacts, ask: null });
  await tick();
  expect(JSON.stringify(current())).toContain(ASK_CHANGED);
  cleanup();
});

it('Composer rechecks an expired version and offers a plain link without opening or copying', async () => {
  const time = vi.spyOn(Date, 'now').mockReturnValue(10);
  const current = () => composer({ request: ask, initialChannel: 'sms' });
  const assigned = vi.fn();
  Object.assign(win.location, { assign: assigned });
  m.send.mockResolvedValue({ contacts, ask });
  tap(current(), 'Get Text ready');
  await tick();
  time.mockReturnValue(10 + CONTACT_CHECK_MS);
  tap(current(), 'Copy & open Messages');
  await tick();
  expect(m.send).toHaveBeenCalledTimes(2);
  expect(assigned).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  const link = find(current(), (n) => n.type === 'a' && labelled('Copy & open Messages')(n));
  expect(link?.props?.href).toBe(`sms:${contacts.sms}`);
  const preventDefault = vi.fn();
  (link?.props?.onClick as (event: { preventDefault: () => void }) => void)({ preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();
  expect(copy).toHaveBeenCalledExactlyOnceWith('Hello Sam');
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
