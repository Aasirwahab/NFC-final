import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BookNow, type BookingPerson } from '@/app/(app)/sessions/[id]/edit/book-now';
import { CalCalendar } from '@/components/cal-calendar';
import { parseBookingUrl } from '@/lib/booking/link';
import { ApiError, apiGet, apiSend } from '@/lib/http/client';
import { decide } from '@/lib/autopilot/decide';
import { baseFacts } from '../helpers/autopilot';

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  layout: [] as (() => void | (() => void))[],
  effects: [] as (() => void | (() => void))[],
  cal: vi.fn(),
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useLayoutEffect: (effect: () => void) => hooks.layout.push(effect),
  useEffect: (effect: () => void, deps: unknown[]) => {
    const index = hooks.index++;
    const previous = hooks.slots[index] as unknown[] | undefined;
    if (!previous || deps.some((dep, i) => !Object.is(dep, previous[i]))) {
      hooks.slots[index] = deps;
      hooks.effects.push(effect);
    }
  },
  useRef: (current: unknown) => (hooks.slots[hooks.index++] ??= { current }),
  useState: (value: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.slots)) hooks.slots[index] = typeof value === 'function' ? value() : value;
    return [hooks.slots[index], (next: unknown) => (hooks.slots[index] = next)];
  },
}));
vi.mock('@calcom/embed-react', () => ({
  default: () => null,
  getCalApi: async () => hooks.cal,
}));
vi.mock('@/lib/http/client', async (original) => ({
  ...(await original<typeof import('@/lib/http/client')>()),
  apiSend: vi.fn(),
  apiGet: vi.fn(),
}));

type ElementProps = {
  children?: ReactNode;
  role?: string;
  email?: string;
  ref?: unknown;
  onClick: () => unknown;
  onClose: (event: { currentTarget: { open: boolean } }) => void;
  onCancel: (event: { preventDefault: () => void }) => void;
  onChange: (event: { target: { value: string } }) => void;
  onSubmit: (event: { preventDefault: () => void }) => void;
};
type Element = ReactElement<ElementProps>;
function find(node: ReactNode, match: (element: Element) => boolean): Element | undefined {
  if (!isValidElement<ElementProps>(node)) return;
  if (match(node)) return node;
  return Children.toArray(node.props.children)
    .map((child) => find(child, match))
    .find(Boolean);
}
const button = (node: ReactNode, label: string) =>
  find(node, (element) => element.type === 'button' && element.props.children === label);
const modal = (node: ReactNode) => find(node, (element) => element.type === 'dialog')!;
const calendar = (node: ReactNode) =>
  find(
    node,
    (element) => typeof element.type === 'function' && element.type.name === 'CaptureCalendar',
  );

function setup({
  url = 'https://cal.com/demo-rep/intro',
  email = '',
  id = 'lead-a',
}: { url?: string; email?: string; id?: string } = {}) {
  const onNext = vi.fn(async () => {});
  const onSaved = vi.fn();
  const person: BookingPerson = { name: 'سارة Example', email, link: parseBookingUrl(url)! };
  const view = () => {
    hooks.index = 0;
    hooks.layout = [];
    return BookNow({ owner: 'rep', id, person, onNext, onSaved });
  };
  const ref = modal(view()).props.ref as { current: unknown };
  ref.current = { showModal: vi.fn(), close: vi.fn(), closest: () => null };
  const dispose = hooks.layout[0]!();
  return { view, onNext, onSaved, dispose };
}

function enterEmail(view: ReturnType<typeof setup>['view'], email = 'sarah@example.test') {
  button(view(), 'Pick a time')!.props.onClick();
  find(view(), (element) => element.type === 'input')!.props.onChange({
    target: { value: email },
  });
  return find(view(), (element) => element.type === 'form')!.props.onSubmit;
}

beforeEach(() => {
  hooks.slots = [];
  hooks.effects = [];
  vi.resetAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

it('can skip or dismiss and only advances once', () => {
  const { view, onNext } = setup();
  button(view(), 'Next person')!.props.onClick();
  modal(view()).props.onCancel({ preventDefault: vi.fn() });
  modal(view()).props.onClose({ currentTarget: { open: false } });
  expect(onNext).toHaveBeenCalledExactlyOnceWith();
  expect(apiGet).not.toHaveBeenCalled();
  expect(apiSend).not.toHaveBeenCalled();
});

it('keeps a personal address on hold after abandoning the calendar', async () => {
  const { view } = setup();
  vi.mocked(apiGet).mockResolvedValue({ current: { details_revision: 2, prospect_email: null } });
  vi.mocked(apiSend).mockResolvedValue({});
  enterEmail(view, 'tom.smith@gmail.com')({ preventDefault: vi.fn() });
  await vi.waitFor(() => expect(calendar(view())).toBeDefined());
  modal(view()).props.onCancel({ preventDefault: vi.fn() });
  expect(apiSend).toHaveBeenCalledOnce();
  const session = vi.mocked(apiSend).mock.calls[0]![2] as {
    prospect_email: string;
    capture_email_shared?: boolean;
  };
  expect(session.prospect_email).toBe('tom.smith@gmail.com');
  expect(
    decide('first', baseFacts({ session }), {
      now: Date.parse('2027-01-12T10:00:00Z'),
      approved: true,
      seesReplies: false,
    }),
  ).toMatchObject({ action: 'hold', reason: 'personal_address' });
});

it('saves only a booking address before rendering the prefilled Cal calendar', async () => {
  const { view } = setup();
  const save = Promise.withResolvers<unknown>();
  vi.mocked(apiGet).mockResolvedValue({ current: { details_revision: 2, prospect_email: null } });
  vi.mocked(apiSend).mockReturnValue(save.promise);
  const submit = enterEmail(view);
  submit({ preventDefault: vi.fn() });
  submit({ preventDefault: vi.fn() });
  await vi.waitFor(() =>
    expect(apiSend).toHaveBeenCalledExactlyOnceWith(
      '/api/sessions/lead-a',
      'PATCH',
      {
        prospect_email: 'sarah@example.test',
        capture_run: true,
        offline: { expected_revision: 2, save_id: expect.any(String) },
      },
      expect.anything(),
    ),
  );
  expect(calendar(view())).toBeUndefined();
  save.resolve({ revision: 3 });
  await vi.waitFor(() => expect(calendar(view())).toBeDefined());
  const embed = calendar(view())!;
  const previousSlots = hooks.slots;
  hooks.slots = [];
  hooks.index = 0;
  const rendered = (embed.type as unknown as (props: unknown) => ReactNode)(embed.props);
  hooks.layout.forEach((effect) => effect());
  expect(find(rendered, (element) => element.type === CalCalendar)?.props).toMatchObject({
    sessionId: 'lead-a',
    name: 'سارة Example',
    email: 'sarah@example.test',
    link: { kind: 'cal', calLink: 'demo-rep/intro' },
  });
  hooks.slots = previousSlots;
  const cleanup = hooks.effects[0]!();
  await vi.waitFor(() => expect(hooks.cal.mock.calls[0]?.[0]).toBe('on'));
  const listener = hooks.cal.mock.calls[0]![1];
  expect(listener.action).toBe('bookingSuccessful');
  listener.callback();
  listener.callback();
  await vi.waitFor(() => expect(apiSend).toHaveBeenCalledTimes(2));
  expect(apiSend).toHaveBeenLastCalledWith(
    '/api/sessions/lead-a/booked',
    'POST',
    {},
    expect.anything(),
  );
  expect(button(view(), 'Next person')).toBeDefined();
  expect(calendar(view())).toBeUndefined();
  cleanup?.();
  expect(hooks.cal).toHaveBeenLastCalledWith('off', listener);
});

it('keeps one Cal listener and calls the latest callback across calendar rerenders', async () => {
  const { view } = setup({ email: 'sarah@example.test' });
  button(view(), 'Pick a time')!.props.onClick();
  const embed = calendar(view())!;
  const renderCalendar = embed.type as unknown as (props: unknown) => ReactNode;
  const first = vi.fn();
  const latest = vi.fn();
  hooks.slots = [];
  hooks.index = 0;
  hooks.layout = [];
  renderCalendar({ ...embed.props, onBooked: first });
  hooks.layout.forEach((effect) => effect());
  const cleanup = hooks.effects[0]!();
  await vi.waitFor(() => expect(hooks.cal).toHaveBeenCalledWith('on', expect.anything()));
  const listener = hooks.cal.mock.calls[0]![1];
  hooks.index = 0;
  hooks.layout = [];
  hooks.effects = [];
  renderCalendar({ ...embed.props, onBooked: latest });
  hooks.layout.forEach((effect) => effect());
  expect(hooks.effects).toEqual([]);
  listener.callback();
  listener.callback();
  expect(latest).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  cleanup?.();
  expect(hooks.cal.mock.calls).toEqual([
    ['on', listener],
    ['ui', { hideEventTypeDetails: true }],
    ['off', listener],
  ]);
});

it('uses an email saved in the meantime and keeps revision and duplicate errors in the email step', async () => {
  const { view } = setup();
  vi.mocked(apiGet)
    .mockResolvedValueOnce({ current: { details_revision: 2, prospect_email: null } })
    .mockResolvedValueOnce({ current: { details_revision: 3, prospect_email: null } })
    .mockResolvedValueOnce({
      current: { details_revision: 4, prospect_email: 'new@example.test' },
    });
  vi.mocked(apiSend)
    .mockRejectedValueOnce(new ApiError(409, 'Changed', 'lead_changed'))
    .mockRejectedValueOnce(new ApiError(409, 'Duplicate', 'duplicate_lead'));
  enterEmail(view)({ preventDefault: vi.fn() });
  const error = () => find(view(), ({ props }) => props.role === 'alert')?.props.children;
  await vi.waitFor(() => expect(error()).toBe('Their details changed. Try again.'));
  find(view(), ({ type }) => type === 'form')!.props.onSubmit({ preventDefault: vi.fn() });
  await vi.waitFor(() => expect(error()).toBe('That email is on another saved person.'));
  find(view(), ({ type }) => type === 'form')!.props.onSubmit({ preventDefault: vi.fn() });
  await vi.waitFor(() => expect(calendar(view())?.props.email).toBe('new@example.test'));
  expect(apiSend).toHaveBeenCalledTimes(2);
});

it('saves the email before offering an external calendar and opens it only from its own tap', async () => {
  const open = vi.fn();
  vi.stubGlobal('window', { open });
  const email = Promise.withResolvers<unknown>();
  vi.mocked(apiGet).mockResolvedValue({ current: { details_revision: 2, prospect_email: null } });
  vi.mocked(apiSend).mockReturnValue(email.promise);
  const { view } = setup({ url: 'https://calendar.example.test/intro' });
  enterEmail(view)({ preventDefault: vi.fn() });
  await vi.waitFor(() => expect(apiSend).toHaveBeenCalledOnce());
  expect(open).not.toHaveBeenCalled();
  expect(button(view(), 'Open calendar')).toBeUndefined();
  email.resolve({ revision: 3 });
  await vi.waitFor(() => expect(button(view(), 'Open calendar')).toBeDefined());
  expect(open).not.toHaveBeenCalled();
  const openCalendar = button(view(), 'Open calendar')!.props.onClick;
  openCalendar();
  openCalendar();
  expect(open).toHaveBeenCalledExactlyOnceWith(
    'https://calendar.example.test/intro',
    '_blank',
    'noopener,noreferrer',
  );
  expect(button(view(), 'Yes, booked')).toBeDefined();
});

it('shows Marking until a failure and then retries only from Try again', async () => {
  vi.stubGlobal('window', { open: vi.fn() });
  const mark = Promise.withResolvers<unknown>();
  vi.mocked(apiSend).mockReturnValueOnce(mark.promise).mockResolvedValue({ ok: true });
  const { view } = setup({
    url: 'https://calendar.example.test/intro',
    email: 'sarah@example.test',
  });
  button(view(), 'Open calendar')!.props.onClick();
  expect(apiSend).not.toHaveBeenCalled();
  const yes = button(view(), 'Yes, booked')!.props.onClick;
  const marking = yes();
  void yes();
  expect(apiSend).toHaveBeenCalledOnce();
  expect(find(view(), ({ props }) => props.role === 'status')?.props.children).toBe('Marking…');
  expect(button(view(), 'Try again')).toBeUndefined();
  mark.reject(new Error('Network'));
  await marking;
  expect(find(view(), ({ props }) => props.role === 'status')).toBeUndefined();
  expect(find(view(), ({ props }) => props.role === 'alert')?.props.children).toBe(
    'Could not mark booked.',
  );
  await button(view(), 'Try again')!.props.onClick();
  expect(find(view(), ({ props }) => props.role === 'status')).toBeDefined();
  expect(button(view(), 'Next person')).toBeDefined();
  expect(button(view(), 'Try again')).toBeUndefined();
  expect(vi.mocked(apiSend).mock.calls.map(([path]) => path)).toEqual([
    '/api/sessions/lead-a/booked',
    '/api/sessions/lead-a/booked',
  ]);
});

it('moves on without a write from the external calendar’s Not yet action', () => {
  vi.stubGlobal('window', { open: vi.fn() });
  const { view, onNext } = setup({
    url: 'https://calendar.example.test/intro',
    email: 'sarah@example.test',
  });
  button(view(), 'Open calendar')!.props.onClick();
  button(view(), 'Not yet')!.props.onClick();
  expect(onNext).toHaveBeenCalledExactlyOnceWith();
  expect(apiSend).not.toHaveBeenCalled();
});

it('finishes the email save for the dismissed person without opening another calendar', async () => {
  const { view, dispose, onSaved, onNext } = setup();
  const pending = Promise.withResolvers<unknown>();
  vi.mocked(apiGet).mockReturnValueOnce(pending.promise);
  enterEmail(view)({ preventDefault: vi.fn() });
  modal(view()).props.onCancel({ preventDefault: vi.fn() });
  dispose?.();
  hooks.slots = [];
  const other = setup({ id: 'lead-b', email: 'other@example.test' });
  pending.resolve({ current: { details_revision: 1, prospect_email: null } });
  await vi.waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith({ reachable: true }));
  expect(onNext).toHaveBeenCalledOnce();
  expect(apiSend).toHaveBeenCalledExactlyOnceWith(
    '/api/sessions/lead-a',
    'PATCH',
    expect.objectContaining({ prospect_email: 'sarah@example.test' }),
    expect.not.objectContaining({ signal: expect.anything() }),
  );
  expect(calendar(other.view())).toBeUndefined();
  expect(button(other.view(), 'Pick a time')).toBeDefined();
});

it('finishes the booking mark for the dismissed person in the background', async () => {
  vi.stubGlobal('window', { open: vi.fn() });
  const mark = Promise.withResolvers<unknown>();
  vi.mocked(apiSend).mockReturnValue(mark.promise);
  const { view, dispose, onNext, onSaved } = setup({
    url: 'https://calendar.example.test/intro',
    email: 'sarah@example.test',
  });
  button(view(), 'Open calendar')!.props.onClick();
  const done = button(view(), 'Yes, booked')!.props.onClick();
  modal(view()).props.onCancel({ preventDefault: vi.fn() });
  dispose?.();
  expect(onNext).toHaveBeenCalledOnce();
  expect(onSaved).not.toHaveBeenCalled();
  expect(apiSend).toHaveBeenCalledExactlyOnceWith(
    '/api/sessions/lead-a/booked',
    'POST',
    {},
    expect.not.objectContaining({ signal: expect.anything() }),
  );
  mark.resolve({ ok: true });
  await done;
  expect(onSaved).toHaveBeenCalledExactlyOnceWith({ booked: true });
});
