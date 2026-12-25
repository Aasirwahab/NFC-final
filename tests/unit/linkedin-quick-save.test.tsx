import { isValidElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PhonePerson } from '@/app/(app)/sessions/[id]/edit/phone-person';
import { ReachBy } from '@/app/(app)/sessions/[id]/edit/reach-by';
import { classifyQr } from '@/lib/capture/qr';
import { DEFAULT_FOLLOWUP_PREFS } from '@/lib/domain/followup-prefs';
import { reachOptions } from '@/lib/domain/reach-by';
import { reachTargets } from '@/lib/rep/reach';
import { offlineStore, type Draft, type DraftInput } from '@/lib/offline/store';
import { NO_CARD } from '@/lib/capture/card-fields';
import { apiGet } from '@/lib/http/client';
import { runSync, SyncFailure } from '@/lib/offline/sync';
import { OfflineIdb } from '../helpers/offline-idb';

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  changed: false,
  effects: [] as (() => void)[],
  cleanup: new Map<number, () => void>(),
  run: { owner: 'test-owner', busy: false, enable: vi.fn(), complete: vi.fn(), record: vi.fn() },
  router: { refresh: vi.fn() },
}));

vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  function effect(fn: () => void | (() => void), deps?: unknown[]) {
    const index = hooks.index++;
    const before = hooks.slots[index] as unknown[] | undefined;
    if (deps && before && deps.every((d, i) => Object.is(d, before[i]))) return;
    hooks.slots[index] = deps;
    hooks.effects.push(() => {
      hooks.cleanup.get(index)?.();
      const cleanup = fn();
      if (cleanup) hooks.cleanup.set(index, cleanup);
      else hooks.cleanup.delete(index);
    });
  }
  function memo(fn: () => unknown, deps: unknown[]) {
    const i = hooks.index++;
    const before = hooks.slots[i] as { deps: unknown[]; value: unknown } | undefined;
    if (before && deps.every((d, n) => Object.is(d, before.deps[n]))) return before.value;
    const value = fn();
    hooks.slots[i] = { deps, value };
    return value;
  }
  return {
    ...react,
    ViewTransition: undefined,
    startTransition: (fn: () => void) => fn(),
    useContext: () => 'follow',
    useEffect: effect,
    useLayoutEffect: effect,
    useEffectEvent: (fn: unknown) => fn,
    useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
    useMemo: memo,
    useRef: (current: unknown) => (hooks.slots[hooks.index++] ??= { current }),
    useState: (initial: unknown) => {
      const i = hooks.index++;
      const slots = hooks.slots;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [
        slots[i],
        (update: unknown) => {
          const value = typeof update === 'function' ? update(slots[i]) : update;
          if (!Object.is(slots[i], value)) hooks.changed = true;
          slots[i] = value;
        },
      ];
    },
  };
});
vi.mock('next/navigation', () => ({ useRouter: () => hooks.router }));
vi.mock('@/app/(app)/sessions/[id]/edit/run', () => ({ useRun: () => hooks.run }));
vi.mock('@/lib/http/client', async (original) => ({
  ...(await original<typeof import('@/lib/http/client')>()),
  apiSend: vi.fn(),
  apiGet: vi.fn(),
}));

const linkedin = 'https://www.linkedin.com/in/example-badge-413';
const other = 'https://www.linkedin.com/in/example-badge-999';
const person = { id: 'lead-a', owner: 'test-owner', captured_at: '2026-12-24T10:00:00Z' };
function draft(input: DraftInput): Draft {
  return {
    ...input,
    revision: (input.revision ?? 0) + 1,
    serverRevision: 0,
    attempts: 0,
    nextTry: 0,
    state: 'waiting',
    lastError: null,
  };
}

function render(view: () => ReactElement) {
  for (let i = 0; i < 20; i++) {
    hooks.index = 0;
    hooks.effects = [];
    hooks.changed = false;
    const tree = view();
    hooks.effects.forEach((fn) => fn());
    if (!hooks.changed) return tree;
  }
  throw new Error('Render did not settle');
}
type NodeProps = {
  children?: unknown;
  'aria-label'?: string;
  'aria-current'?: string;
  value?: string;
  onClick: () => void;
  onChange: (event: { target: { value: string }; nativeEvent: object }) => void;
  onCode: (qr: ReturnType<typeof classifyQr>) => void;
  onRetake: () => void;
};
function find(
  node: unknown,
  test: (element: ReactElement<NodeProps>) => boolean,
): ReactElement<NodeProps> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, test);
      if (found) return found;
    }
  } else if (isValidElement<NodeProps>(node)) {
    if (test(node)) return node;
    return find(node.props.children, test);
  }
}
const button = (tree: ReactElement, label: string) =>
  find(tree, ({ type, props }) => type === 'button' && props.children === label);
const status = (tree: ReactElement) =>
  find(tree, ({ props }) => props.children === 'LinkedIn saved');
const camera = (tree: ReactElement) => find(tree, ({ props }) => !!props.onCode)!.props;
const change = (tree: ReactElement, label: string, value: string) =>
  find(tree, ({ props }) => props['aria-label'] === label)!.props.onChange({
    target: { value },
    nativeEvent: {},
  });
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const realPut = offlineStore.putDraft;
const store = vi.spyOn(offlineStore, 'putDraft');
const idb = new OfflineIdb();

beforeEach(() => {
  hooks.slots = [];
  vi.stubGlobal('navigator', { onLine: true });
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      localStorage: storage,
      location: { href: 'https://app.example.test/sessions/lead-a/edit' },
    }),
  );
  vi.stubGlobal('document', Object.assign(new EventTarget(), { getElementById: () => null }));
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
  store.mockImplementation(async (input) => draft(input));
});
afterEach(() => {
  hooks.cleanup.forEach((fn) => fn());
  hooks.cleanup.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('Phone capture', () => {
  it.each(['Keep mine', 'Use saved'])('resolves a rejected phone draft with %s', async (choice) => {
    vi.stubGlobal('indexedDB', idb.factory);
    store.mockImplementation(realPut);
    const lead = { ...person, id: crypto.randomUUID() };
    const photo = { purpose: 'business_card', blob: new Blob(['fictional photo']) };
    const current = { details_revision: 4, linkedin_url: other, prospect_company: 'Other Device' };
    let revision = current.details_revision;
    const write = vi.fn(async (_draft, pending) => {
      if (pending.expected !== revision) throw new SyncFailure(409, 'lead_changed');
      return ++revision;
    });
    const sync = () =>
      runSync({
        store: offlineStore,
        transport: {
          account: async () => lead.owner,
          create: async () => {},
          save: write,
        },
      });
    await store({ ...lead, fields: { linkedin_url: linkedin }, photos: [photo] });
    await sync();
    const entry = await offlineStore.get(lead.owner, lead.id);
    expect(entry?.lastError).toBe('lead_changed');
    vi.mocked(apiGet).mockResolvedValue({ current });
    const view = () => render(() => PhonePerson({ person: lead, draft: entry }));
    change(view(), 'Company', 'My Typing');
    button(view(), 'Topics')!.props.onClick();
    (button(view(), 'Save') ?? button(view(), 'Next person'))!.props.onClick();
    await vi.waitFor(() => expect(button(view(), choice)).toBeDefined());
    expect(find(view(), ({ props }) => props['aria-label'] === 'Company')?.props.value).toBe(
      'My Typing',
    );
    expect(hooks.run.complete).not.toHaveBeenCalled();
    button(view(), choice)!.props.onClick();
    await vi.waitFor(() => expect(button(view(), choice)).toBeUndefined());
    const resolved = await offlineStore.get(lead.owner, lead.id);
    if (choice === 'Use saved') {
      expect(resolved).toMatchObject({
        serverRevision: 4,
        lastError: 'photos_kept',
        fields: { prospect_company: 'Other Device' },
      });
      expect(find(view(), ({ props }) => props['aria-label'] === 'Company')?.props.value).toBe(
        'Other Device',
      );
      await sync();
      expect(write).toHaveBeenCalledTimes(1);
    } else {
      expect(resolved).toMatchObject({
        serverRevision: 4,
        state: 'waiting',
        fields: { prospect_company: 'My Typing' },
      });
      expect(resolved?.pending).toBeUndefined();
      // A third device changed the lead before the queued retry reached the server.
      revision++;
      await sync();
      expect(write.mock.lastCall?.[1]).toMatchObject({
        expected: 4,
        fields: { prospect_company: 'My Typing' },
      });
      expect((await offlineStore.get(lead.owner, lead.id))?.lastError).toBe('lead_changed');
    }
    expect(await resolved?.photos[0]?.blob.text()).toBe('fictional photo');
    await offlineStore.remove(lead.owner, lead.id, resolved!.revision);
  });

  it.each([
    'duplicate_lead',
    'lead_deleted',
    'lead_changed',
    'invalid_request',
    'capture_expired',
    'sign_in',
  ])('does not present a stopped %s draft as saved', (lastError) => {
    const entry = {
      ...draft({ ...person, fields: { linkedin_url: linkedin }, photos: [] }),
      state: lastError === 'sign_in' ? ('waiting' as const) : ('needs_attention' as const),
      lastError,
    };
    const view = () => render(() => PhonePerson({ person, draft: entry }));
    button(view(), 'Topics')!.props.onClick();
    expect(status(view())).toBeUndefined();
    expect(button(view(), 'Next person')).toBeUndefined();
  });

  it('still shows a synced profile when only its photos are kept', () => {
    const entry = {
      ...draft({ ...person, fields: { linkedin_url: linkedin }, photos: [] }),
      state: 'needs_attention' as const,
      lastError: 'photos_kept',
    };
    const view = () => render(() => PhonePerson({ person, draft: entry }));
    button(view(), 'Topics')!.props.onClick();
    expect(status(view())).toBeDefined();
  });

  it('does not mix a different vCard with the LinkedIn profile just cleared', async () => {
    const view = () => render(() => PhonePerson({ person }));
    camera(view()).onCode(classifyQr(linkedin));
    await settled();
    button(view(), 'Who')!.props.onClick();
    change(view(), 'LinkedIn link', '');
    camera(view()).onCode({
      kind: 'vcard',
      card: { ...NO_CARD, name: 'Other Example', email: 'other@example.test' },
      linkedin: other,
    });
    const result = view();
    expect(find(result, ({ props }) => props['aria-label'] === 'Name')?.props.value).toBe('');
    expect(find(result, ({ props }) => props['aria-label'] === 'LinkedIn link')?.props.value).toBe(
      '',
    );
    expect(
      find(result, ({ props }) => String(props.children).includes('different LinkedIn')),
    ).toBeDefined();
  });

  it('restores the same saved QR after a clear without another write', async () => {
    const view = () => render(() => PhonePerson({ person }));
    camera(view()).onCode(classifyQr(linkedin));
    await settled();
    button(view(), 'Who')!.props.onClick();
    change(view(), 'LinkedIn link', '');
    camera(view()).onCode(classifyQr(linkedin));
    await settled();
    expect(status(view())).toBeDefined();
    expect(store).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    'saves one draft with signal=%s, including Retake and Next person',
    async (online) => {
      vi.stubGlobal('navigator', { onLine: online });
      const view = () => render(() => PhonePerson({ person }));
      camera(view()).onCode(classifyQr(linkedin));
      await settled();
      const saved = view();
      expect(status(saved)).toBeDefined();
      expect(button(saved, 'Topics')?.props['aria-current']).toBe('step');
      expect(store).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          id: person.id,
          photos: [],
          fields: expect.objectContaining({ linkedin_url: linkedin, prospect_name: '' }),
        }),
        expect.anything(),
      );
      button(saved, 'Who')!.props.onClick();
      camera(view()).onRetake();
      camera(view()).onCode(classifyQr(other));
      expect(view()).toBeDefined();
      expect(store).toHaveBeenCalledOnce();
      camera(view()).onCode(classifyQr(linkedin));
      expect(status(view())).toBeDefined();
      expect(store).toHaveBeenCalledOnce();

      button(view(), 'Add contact')!.props.onClick();
      const reach = view();
      expect(
        find(reach, ({ props }) => props.children === 'How can you reach them?'),
      ).toBeDefined();
      // The prompt's Add contact routes back to Who.
      const footer = find(reach, ({ type }) => type === 'footer')!;
      button(footer, 'Add contact')!.props.onClick();
      change(view(), 'Phone or email', 'attendee@example.test');
      button(view(), 'Next person')!.props.onClick();
      await settled();
      expect(store.mock.calls.map(([input]) => [input.id, input.revision])).toEqual([
        [person.id, undefined],
        [person.id, 1],
      ]);
      expect(store.mock.calls[1]?.[0].fields.prospect_email).toBe('attendee@example.test');
      expect(hooks.run.complete).toHaveBeenCalledWith(
        person.id,
        'example badge 413',
        expect.anything(),
        true,
        undefined,
      );
    },
  );

  it('lets a slow QR write finish for its original person after leaving the form', async () => {
    const pending = Promise.withResolvers<Draft>();
    store.mockReturnValueOnce(pending.promise);
    const view = () => render(() => PhonePerson({ person }));
    camera(view()).onCode(classifyQr(linkedin));
    expect(button(view(), 'Topics')?.props['aria-current']).toBe('step');
    expect(status(view())).toBeUndefined();
    hooks.cleanup.forEach((fn) => fn());
    hooks.cleanup.clear();
    const original = hooks.slots;
    hooks.slots = [];
    const next = () => render(() => PhonePerson({ person: { ...person, id: 'lead-b' } }));
    expect(button(next(), 'Who')?.props['aria-current']).toBe('step');
    pending.resolve(draft(store.mock.calls[0]![0]));
    await settled();
    expect(status(next())).toBeUndefined();
    expect(hooks.run.complete).not.toHaveBeenCalled();
    expect(store).toHaveBeenCalledOnce();
    // Undo temporarily hides a form while keeping its state. The status is ready on return.
    hooks.slots = original;
    expect(status(view())).toBeDefined();
    expect(button(view(), 'Next person')).toBeDefined();
  });
});

it('copies the neutral message and opens the saved profile from a nameless lead', async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  const open = vi.fn(() => ({ opener: {} }));
  Object.assign(window, { open });
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
  const targets = reachTargets(
    {
      linkedin_url: linkedin,
      prospect_name: null,
      prospect_email: null,
      prospect_phone: null,
      prospect_submitted_email: null,
      prospect_submitted_phone: null,
    },
    null,
    {
      prospectName: null,
      repFullName: 'Example Rep',
      eventName: 'Example Event',
      problem: null,
      businessName: null,
    },
  );
  const tree = render(() =>
    ReachBy({
      sessionId: person.id,
      first: 'They',
      initial: 'linkedin',
      request: null,
      options: reachOptions(DEFAULT_FOLLOWUP_PREFS, null, 'They'),
      targets,
      shareText: '',
      metInPerson: false,
    }),
  );
  button(tree, 'Copy draft & open LinkedIn')!.props.onClick();
  expect(copy).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Hi, good to meet you/));
  expect(copy.mock.calls[0]?.[0]).not.toContain('badge');
  expect(open).toHaveBeenCalledExactlyOnceWith(linkedin, '_blank');
});
