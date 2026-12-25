import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  states: [] as unknown[],
  refs: [] as unknown[],
  index: 0,
  refIndex: 0,
  effectRun: false,
  send: vi.fn(),
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffectEvent: (fn: unknown) => fn,
  useContext: () => 'follow',
  useLayoutEffect: () => undefined,
  useEffect: (effect: () => void) => {
    if (!m.effectRun) {
      m.effectRun = true;
      effect();
    }
  },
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
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/http/client', async (original) => ({
  ...(await original<typeof import('@/lib/http/client')>()),
  apiSend: m.send,
}));
import { Composer } from '@/app/(app)/sessions/[id]/edit/composer';
import { ApiError } from '@/lib/http/client';
import type { ComposerChannel } from '@/lib/followup/composer';

const contacts = {
  email: 'sam@example.com',
  whatsapp: '447700900123',
  sms: '+447700900123',
  linkedin: 'https://www.linkedin.com/in/sam',
};
const ai = Object.fromEntries(
  (['email', 'whatsapp', 'sms', 'linkedin'] as const).map((c) => [
    c,
    { body: 'Hello Sam', subject: null, versionId: 'v1' },
  ]),
) as Record<ComposerChannel, { body: string; subject: null; versionId: string }>;
const props: Parameters<typeof Composer>[0] = {
  sessionId: 's',
  first: 'Sam',
  contacts,
  initialChannel: 'sms',
  ai,
  pinned: null,
  point: null,
  state: { latest: {}, pending: null, reminder: null, history: [] },
  closed: null,
  request: null,
  timeZone: 'UTC',
};
function render(over: Partial<typeof props> = {}) {
  m.index = 0;
  m.refIndex = 0;
  return Composer({ ...props, ...over });
}
function button(node: unknown, label: string): (() => void) | undefined {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = button(child, label);
      if (found) return found;
    }
    return;
  }
  const element = node as { type?: unknown; props?: { children?: unknown; onClick?: () => void } };
  if (element.type === 'button' && element.props?.children === label) return element.props.onClick;
  return button(element.props?.children, label);
}
type TestElement = {
  type?: unknown;
  props: {
    children?: unknown;
    value?: string;
    onChange: (event: { target: { value: string } }) => void;
  };
};
function element(node: unknown, type: string): TestElement | undefined {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = element(child, type);
      if (found) return found;
    }
    return;
  }
  const item = node as TestElement;
  return item.type === type ? item : element(item.props?.children, type);
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
beforeEach(() => {
  m.states = [];
  m.refs = [];
  m.effectRun = false;
  m.send.mockReset();
  vi.stubGlobal('window', {
    location: {
      href: '',
      assign(href: string) {
        this.href = href;
      },
    },
  });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
});
afterEach(() => vi.unstubAllGlobals());

it('copies and opens LinkedIn in the tap before recording the hand-off', async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  const popup = { opener: {} };
  const open = vi.fn(() => popup);
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
  vi.stubGlobal('window', { open });
  m.send
    .mockResolvedValueOnce({ contacts, ask: null })
    .mockResolvedValueOnce({ id: 'h', contacts });
  button(render({ initialChannel: 'linkedin' }), 'Get LinkedIn ready')!();
  await tick();
  button(render({ initialChannel: 'linkedin' }), 'Copy & open LinkedIn')!();
  expect(copy).toHaveBeenCalledWith('Hello Sam');
  expect(open).toHaveBeenCalledExactlyOnceWith(contacts.linkedin, '_blank');
  expect(popup.opener).toBeNull();
  expect(copy.mock.invocationCallOrder[0]!).toBeLessThan(m.send.mock.invocationCallOrder[1]!);
  expect(open.mock.invocationCallOrder[0]!).toBeLessThan(m.send.mock.invocationCallOrder[1]!);
  await tick();
  vi.unstubAllGlobals();
});

it('shows a plain link and records nothing when LinkedIn is blocked', async () => {
  vi.stubGlobal('window', { open: vi.fn(() => null) });
  vi.stubGlobal('navigator', {});
  m.send.mockResolvedValueOnce({ contacts, ask: null });
  button(render({ initialChannel: 'linkedin' }), 'Get LinkedIn ready')!();
  await tick();
  button(render({ initialChannel: 'linkedin' }), 'Copy & open LinkedIn')!();
  const content = JSON.stringify(render({ initialChannel: 'linkedin' }));
  expect(content).toContain(contacts.linkedin);
  expect(content).toContain('"target":"_blank"');
  expect(content).not.toContain('Did you send it');
  expect(m.send).toHaveBeenCalledTimes(1);
});

it('opens email in the tap and records only once the browser goes hidden', async () => {
  m.send.mockResolvedValueOnce({ contacts, ask: null }).mockResolvedValueOnce({ id: 'h' });
  button(render({ initialChannel: 'email' }), 'Get Email ready')!();
  await tick();
  button(render({ initialChannel: 'email' }), 'Open email')!();
  expect(window.location.href).toMatch(/^mailto:/);
  expect(m.send).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(render({ initialChannel: 'email' }))).not.toContain('Did you send it');
  Object.assign(document, { visibilityState: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  document.dispatchEvent(new Event('visibilitychange'));
  await tick();
  expect(m.send).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(render({ initialChannel: 'email' }))).toContain('Did you send it');
});

it('drops a prepared handoff when the contact changes on refresh', async () => {
  m.send.mockResolvedValueOnce({ contacts, ask: null });
  button(render({ initialChannel: 'linkedin' }), 'Get LinkedIn ready')!();
  await tick();
  expect(
    button(
      render({ initialChannel: 'linkedin', contacts: { ...contacts, linkedin: null } }),
      'Copy & open LinkedIn',
    ),
  ).toBeUndefined();
});

it('copies SMS text in the tap and records the hand-off only when the browser goes hidden', async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
  vi.stubGlobal('window', {
    location: {
      href: '',
      assign(href: string) {
        this.href = href;
      },
    },
  });
  m.send
    .mockResolvedValueOnce({ contacts, ask: null })
    .mockResolvedValueOnce({ id: 'h', contacts });
  button(render(), 'Get Text ready')!();
  await tick();
  button(render(), 'Copy & open Messages')!();
  expect(copy).toHaveBeenCalledWith('Hello Sam');
  expect(window.location.href).toMatch(/^sms:/);
  expect(m.send).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(render())).not.toContain('Did you send it');
  Object.assign(document, { visibilityState: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  document.dispatchEvent(new Event('visibilitychange'));
  expect(m.send).toHaveBeenCalledTimes(2);
  expect(copy.mock.invocationCallOrder[0]!).toBeLessThan(m.send.mock.invocationCallOrder[1]!);
  await tick();
  expect(JSON.stringify(render())).toContain('Did you send it');
  vi.unstubAllGlobals();
});

it.each([409, 422, 404])('clears ready after a %s hand-off failure', async (status) => {
  m.send
    .mockResolvedValueOnce({ contacts, ask: null })
    .mockRejectedValueOnce(new ApiError(status, 'failure'));
  button(render({ initialChannel: 'email' }), 'Get Email ready')!();
  await tick();
  button(render({ initialChannel: 'email' }), 'Open email')!();
  Object.assign(document, { visibilityState: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  await tick();
  expect(button(render({ initialChannel: 'email' }), 'Get Email ready')).toBeDefined();
});

it('reuses the saved own version on a direct visit', async () => {
  const own = {
    id: 'own-v1',
    channel: 'sms' as const,
    origin: 'own' as const,
    body: 'My words',
    subject: null,
    createdAt: '2026-01-01',
  };
  m.send.mockResolvedValueOnce({ contacts, ask: null });
  button(render({ state: { ...props.state, latest: { sms: own } } }), 'Get Text ready')!();
  await tick();
  expect(m.send).toHaveBeenCalledTimes(1);
  expect(m.send.mock.calls[0]![2]).toEqual({
    action: 'handoff',
    versionId: 'own-v1',
    expectedAsk: null,
  });
});

it('restores typed own words after reload and clears them after saving', async () => {
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  const initial = render();
  button(initial, 'My own words')!();
  element(render(), 'textarea')!.props.onChange({ target: { value: 'Unsaved words' } });
  expect(data.get('followup-own:s:sms')).toContain('Unsaved words');
  m.states = [];
  m.refs = [];
  m.effectRun = false;
  render();
  expect(element(render(), 'textarea')!.props.value).toBe('Unsaved words');
  m.send
    .mockResolvedValueOnce({ version: 'own-v2' })
    .mockResolvedValueOnce({ contacts, ask: null });
  button(render(), 'Get Text ready')!();
  await tick();
  expect(data.size).toBe(0);
  vi.unstubAllGlobals();
});

it('offers undo for a replied lead and submits it', async () => {
  m.send.mockResolvedValueOnce({ ok: true });
  button(render({ closed: 'replied' }), 'Undo')!();
  await tick();
  expect(m.send).toHaveBeenCalledWith(expect.any(String), 'POST', { action: 'undo_replied' });
});

it('rejects a past reminder before saving a version', () => {
  element(render(), 'input')!.props.onChange({ target: { value: '2020-01-01T12:00' } });
  button(render(), 'Remind me')!();
  expect(m.states).toContain('Pick a time in the future.');
  expect(m.send).not.toHaveBeenCalled();
});

it('names the next person only after a confirmed handoff succeeds', async () => {
  const handoff = {
    handoffId: 'h',
    versionId: 'v1',
    channel: 'email' as const,
    at: '2026-01-01T09:00:00Z',
  };
  const current = () => render({ nextName: '下一位', state: { ...props.state, pending: handoff } });
  const response = Promise.withResolvers<void>();
  m.send.mockReturnValueOnce(response.promise);
  button(current(), 'Yes, I sent it')!();
  expect(JSON.stringify(current())).not.toContain('Sent. Next:');
  response.resolve();
  await tick();
  expect(JSON.stringify(current())).toMatch(/Sent\. Next:.*下一位/);
});

it.each([true, false])(
  'checks the nameless LinkedIn recipient before opening in one tap (%s)',
  async (matched) => {
    const draft = 'Hi, good to meet you.';
    const saved = { ...contacts, email: null, whatsapp: null, sms: null };
    const popup = { opener: {}, close: vi.fn(), location: { replace: vi.fn() } };
    const open = vi.fn(() => popup);
    const copy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', { open });
    vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
    m.send
      .mockResolvedValueOnce({
        contacts: matched ? saved : { ...saved, linkedin: null },
        ask: null,
      })
      .mockResolvedValueOnce({ id: 'h' });
    const lead = {
      first: 'They',
      directLinkedin: true,
      initialChannel: 'linkedin' as const,
      contacts: saved,
      ai: { ...ai, linkedin: { ...ai.linkedin, body: draft } },
    };
    button(render(lead), 'Copy & open LinkedIn')!();
    expect(open).toHaveBeenCalledExactlyOnceWith('', '_blank');
    expect(copy).toHaveBeenCalledExactlyOnceWith(draft);
    expect(popup.location.replace).not.toHaveBeenCalled();
    await tick();
    if (matched) {
      expect(popup.location.replace).toHaveBeenCalledExactlyOnceWith(contacts.linkedin);
      expect(m.send.mock.calls[1]?.[2]).toMatchObject({
        action: 'event',
        kind: 'handed_off',
        versionId: 'v1',
      });
      expect(JSON.stringify(render(lead))).toContain('Did you send it');
    } else {
      expect(popup.location.replace).not.toHaveBeenCalled();
      expect(popup.close).toHaveBeenCalledOnce();
      expect(m.send).toHaveBeenCalledTimes(1);
    }
  },
);

it('records the LinkedIn hand-off again when the signal drops, in an app that locks the new tab', async () => {
  const saved = { ...contacts, email: null, whatsapp: null, sms: null };
  const popup = {
    set opener(_: unknown) {
      throw new Error('refused');
    },
    close: vi.fn(),
    location: { replace: vi.fn() },
  };
  vi.stubGlobal('window', { open: () => popup });
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
  vi.stubGlobal('setTimeout', (done: () => void) => queueMicrotask(done));
  m.send
    .mockResolvedValueOnce({ contacts: saved, ask: null })
    .mockRejectedValueOnce(new Error('no signal'))
    .mockResolvedValueOnce({ id: 'h' });
  const lead = {
    first: 'They',
    directLinkedin: true,
    initialChannel: 'linkedin' as const,
    contacts: saved,
    ai: { ...ai, linkedin: { ...ai.linkedin, body: 'Hi, good to meet you.' } },
  };
  button(render(lead), 'Copy & open LinkedIn')!();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(popup.location.replace).toHaveBeenCalledExactlyOnceWith(contacts.linkedin);
  expect(popup.close).not.toHaveBeenCalled();
  expect(m.send).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(render(lead))).toContain('Did you send it');
});
