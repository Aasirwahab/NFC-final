import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PhonePerson } from '@/app/(app)/sessions/[id]/edit/phone-person';
import { CameraView } from '@/app/(app)/sessions/[id]/edit/camera';
import { classifyQr } from '@/lib/capture/qr';
import { ShareEmail } from '@/app/(app)/sessions/[id]/edit/share-email';
import { offlineStore, type Draft } from '@/lib/offline/store';
import { ApiError } from '@/lib/http/client';
import { OfflineIdb } from '../helpers/offline-idb';

const m = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  next: vi.fn(),
  create: vi.fn(),
  save: vi.fn(),
  api: vi.fn(),
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: (current: unknown) => (m.slots[m.index++] ??= { current }),
  useState: (value: unknown) => {
    const index = m.index++;
    if (!(index in m.slots)) m.slots[index] = typeof value === 'function' ? value() : value;
    return [m.slots[index], (next: unknown) => (m.slots[index] = next)];
  },
}));
vi.mock('@/app/(app)/sessions/[id]/edit/run', () => ({
  useRun: () => ({ enable: vi.fn(), complete: m.next }),
}));
vi.mock('@/lib/capture/phone-save', () => ({ createPerson: m.create, saveCapture: m.save }));
vi.mock('@/lib/http/client', async (original) => ({
  ...(await original<typeof import('@/lib/http/client')>()),
  apiSend: m.api,
}));

const person = { id: 'source', owner: 'rep', captured_at: '2026-12-24T00:00:00Z' };

function find(
  node: ReactNode,
  match: (element: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | undefined {
  if (!isValidElement<Record<string, unknown>>(node)) return;
  if (match(node)) return node;
  return Children.toArray(node.props.children as ReactNode)
    .map((child) => find(child, match))
    .find(Boolean);
}

function render(draft?: Draft) {
  m.index = 0;
  return PhonePerson({ person, draft });
}

beforeEach(() => {
  m.slots = [];
  vi.clearAllMocks();
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(() => vi.unstubAllGlobals());

it.each([true, false])(
  'explains a short QR and accepts a full LinkedIn profile after Retake (online %s)',
  async (online) => {
    vi.stubGlobal('navigator', { onLine: online });
    const camera = () => find(render(), (e) => e.type === CameraView)!;
    const scan = (url: string) =>
      (camera().props.onCode as (result: ReturnType<typeof classifyQr>) => void)(classifyQr(url));
    scan('https://lnkd.in/example');
    expect(find(render(), (e) => e.props.role === 'alert')?.props.children).toContain('Retake');
    expect(m.save).not.toHaveBeenCalled();
    (camera().props.onRetake as () => void)();
    expect(find(render(), (e) => e.props.role === 'alert')).toBeUndefined();
    const url = 'https://www.linkedin.com/in/ada-example';
    m.save.mockResolvedValueOnce(null);
    scan(url);
    await vi.waitFor(() => expect(m.save.mock.calls[0]?.[0].fields.linkedin_url).toBe(url));
  },
);

it('notifies the sync listener only after the new draft contains the duplicate', async () => {
  vi.stubGlobal('indexedDB', new OfflineIdb().factory);
  const duplicate = { id: '11111111-1111-4111-8111-111111111111', name: 'Ada Example' };
  m.create.mockResolvedValue({ id: person.id });
  m.save.mockRejectedValueOnce(new ApiError(409, 'Duplicate', 'duplicate_lead', { duplicate }));
  const listener = vi.fn(() => offlineStore.get(person.owner, person.id));
  const unsubscribe = offlineStore.onDraftSaved(listener);
  try {
    const name = find(render(), (e) => e.props.id === 'phone-name')!;
    (name.props.onChange as (e: unknown) => void)({ target: { value: 'Ada Example' } });
    const button = find(render(), (e) => e.props.children === 'Let them enter email')!;
    (button.props.onClick as () => void)();
    const form = find(render(), (e) => e.type === ShareEmail)!;
    (form.props.onShare as (value: string) => void)('ada@example.test');
    await vi.waitFor(() => expect(listener).toHaveBeenCalledOnce());
    await expect(listener.mock.results[0]!.value).resolves.toMatchObject({
      duplicate,
      state: 'needs_attention',
      lastError: 'duplicate_lead',
    });
  } finally {
    unsubscribe();
  }
});

it('blocks handover while the phone draft has an active duplicate offer', () => {
  const view = render({
    ...person,
    fields: { prospect_name: 'Ada Example' },
    photos: [],
    revision: 1,
    serverRevision: 0,
    state: 'needs_attention',
    lastError: 'duplicate_lead',
    nextTry: 0,
    attempts: 0,
    duplicate: { id: 'target', name: 'Ada Example' },
  });
  const button = find(view, (e) => e.props.children === 'Let them enter email');
  expect(!button || button.props.disabled).toBeTruthy();
});

it('sends online handover through the capture writer', async () => {
  m.create.mockResolvedValue({ id: person.id });
  m.save.mockImplementation(async (input, expected, write) => {
    await write?.(input.id, { expected_revision: expected, save_id: 'save-id' }, {});
    return null;
  });
  const view = render();
  const name = find(view, (e) => e.props.id === 'phone-name')!;
  (name.props.onChange as (e: unknown) => void)({ target: { value: 'Ada Example' } });
  const button = find(render(), (e) => e.props.children === 'Let them enter email')!;
  (button.props.onClick as () => void)();
  const form = find(render(), (e) => e.type === ShareEmail)!;
  (form.props.onShare as (value: string) => void)('ada@example.test');
  await vi.waitFor(() =>
    expect(m.api).toHaveBeenCalledWith(
      '/api/sessions/source',
      'PATCH',
      expect.objectContaining({
        capture_run: true,
        capture_email_shared: true,
        prospect_email: 'ada@example.test',
        offline: { expected_revision: 0, save_id: 'save-id' },
      }),
      {},
    ),
  );
  expect(m.next).toHaveBeenCalledWith(person.id, expect.any(String), null, true, undefined);
});
