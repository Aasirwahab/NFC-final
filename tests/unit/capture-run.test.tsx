import { afterEach, expect, it, vi } from 'vitest';
import { CaptureRun } from '@/app/(app)/sessions/[id]/edit/run';
import { apiGet, apiSend, NetworkError } from '@/lib/http/client';

// Drive only the owner's commits. Its loader returns distinct keyed forms as the server does.
const hooks = vi.hoisted(() => ({
  index: 0,
  run: null as unknown,
  state: [] as unknown[],
  effects: [] as (() => void)[],
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useContext: () => hooks.run,
  useCallback: (fn: unknown) => fn,
  useEffect: (effect: () => void) => hooks.effects.push(effect),
  useRef: (current: unknown) => (hooks.state[hooks.index++] ??= { current }),
  useState: (initial: unknown) => {
    const slot = hooks.index++;
    if (!(slot in hooks.state))
      hooks.state[slot] = typeof initial === 'function' ? initial() : initial;
    return [
      hooks.state[slot],
      (value: unknown) =>
        (hooks.state[slot] = typeof value === 'function' ? value(hooks.state[slot]) : value),
    ];
  },
}));
vi.mock('@/lib/http/client', async (original) => ({
  ...(await original<typeof import('@/lib/http/client')>()),
  apiGet: vi.fn(),
  apiSend: vi.fn(),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  hooks.state = [];
  hooks.index = 0;
  hooks.effects = [];
  hooks.run = null;
});
function setup(phone = false, offerBooking = true, eventId?: string) {
  vi.useFakeTimers();
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, v: string) => data.set(key, v),
  });
  const history = { pushState: vi.fn(), replaceState: vi.fn() };
  vi.stubGlobal('history', history);
  const loadAction = vi.fn(async (id: string) => <input key={id} defaultValue={id} />);
  const closePhone = phone ? vi.fn() : undefined;
  const render = () => {
    hooks.index = 0;
    hooks.effects = [];
    return CaptureRun({
      owner: 'test',
      initial: 'A',
      eventId,
      closePhone,
      offerBooking,
      loadAction: phone ? undefined : loadAction,
      children: <input key="A" />,
    }).props;
  };
  vi.mocked(apiSend).mockResolvedValue({ id: 'B' });
  return { data, render, loadAction, history };
}
const syntheticBooking = {
  booking: {
    name: 'Sarah Example',
    email: '',
    link: { kind: 'external', href: 'https://calendar.example.test/intro' },
  },
};

it.each([
  { online: false, draft: false },
  { online: true, draft: true },
  { online: true, draft: false },
  { online: true, draft: false, offerBooking: false },
])(
  'advances without a sheet when booking is unavailable (%j)',
  async ({ online, draft, offerBooking = true }) => {
    const { render } = setup(false, offerBooking);
    vi.stubGlobal('navigator', { onLine: online });
    vi.mocked(apiGet).mockResolvedValue({ booking: null });
    render();
    hooks.effects.forEach((effect) => effect());
    await vi.advanceTimersByTimeAsync(1);
    const stored = draft ? ({ id: 'A', revision: 1, fields: {}, photos: [] } as never) : null;
    await render().value.complete('A', 'Sarah', stored);
    expect(apiGet).toHaveBeenCalledTimes(online && !draft && offerBooking ? 1 : 0);
    expect(render().children.props.children[2]).toBeNull();
    expect(render().value.notice?.id).toBe('A');
  },
);

it('offers booking for someone captured from an event page once the phone has sent them', async () => {
  const { render } = setup();
  vi.stubGlobal('navigator', { onLine: true });
  vi.mocked(apiGet).mockResolvedValue(syntheticBooking);
  const { offlineStore } = await import('@/lib/offline/store');
  const get = vi.spyOn(offlineStore, 'get').mockResolvedValue(undefined);
  render();
  hooks.effects.forEach((effect) => effect());
  await vi.advanceTimersByTimeAsync(1);
  const draft = { owner: 'test', id: 'A', eventId: 'E', revision: 1, fields: {}, photos: [] };
  await render().value.complete('A', 'Sarah', draft as never);
  expect(get).toHaveBeenCalledWith('test', 'A');
  expect(render().children.props.children[2]).not.toBeNull();
  get.mockRestore();
});

it('suspends the capture form until Next person and uses the final joined id for booking and Undo', async () => {
  const { render, loadAction } = setup();
  const stop = vi.fn();
  const getUserMedia = vi.fn(async () => ({
    getTracks: () => [{ stop, addEventListener: vi.fn() }],
  }));
  vi.stubGlobal('navigator', { onLine: true, mediaDevices: { getUserMedia } });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('window', new EventTarget());
  vi.mocked(apiGet).mockResolvedValue(syntheticBooking);
  render().value.enable(true);
  render();
  const cleanups = hooks.effects.map((effect) => effect() as unknown);
  const stopCamera = cleanups.at(-1) as () => void;
  await vi.advanceTimersByTimeAsync(1);
  expect(getUserMedia).toHaveBeenCalledOnce();
  const run = render().value;
  await Promise.all([
    run.complete('A', 'Sarah', null, false, 'joined'),
    run.complete('A', 'Sarah', null, false, 'joined'),
  ]);
  expect(apiGet).toHaveBeenCalledOnce();
  expect(apiGet).toHaveBeenCalledWith('/api/sessions/joined/booked', expect.anything());
  const opened = render();
  stopCamera();
  expect(hooks.effects.at(-1)!()).toBeUndefined();
  expect(stop).toHaveBeenCalledOnce();
  expect(opened.children.props.children[1].props.mode).toBe('hidden');
  expect(opened.children.props.children[2].props.id).toBe('joined');
  expect(apiSend).not.toHaveBeenCalled();
  await opened.children.props.children[2].props.onNext();
  const advanced = render();
  const restarted = hooks.effects.at(-1)!() as unknown as () => void;
  await vi.advanceTimersByTimeAsync(1);
  expect(getUserMedia).toHaveBeenCalledTimes(2);
  restarted();
  expect(advanced.children.props.children[1].props.mode).toBe('visible');
  expect(advanced.children.props.children[1].props.children.key).toBe('B');
  expect(advanced.value.notice?.id).toBe('joined');
  await advanced.value.undo();
  expect(loadAction.mock.calls).toEqual([['B'], ['joined']]);
});

it('ignores a late result when the capture run has ended', async () => {
  const { render } = setup();
  vi.stubGlobal('navigator', { onLine: true });
  const pending = Promise.withResolvers<typeof syntheticBooking>();
  vi.mocked(apiGet).mockReturnValue(pending.promise);
  render();
  hooks.effects.forEach((effect) => effect());
  await vi.advanceTimersByTimeAsync(1);
  const run = render().value;
  const done = run.complete('A', 'Sarah');
  run.finish();
  pending.resolve(syntheticBooking);
  await done;
  expect(render().children.props.children[2]).toBeNull();
  expect(apiSend).not.toHaveBeenCalled();
});

it('shows Saved during the booking check and moves on at 2.5 seconds on bad Wi-Fi', async () => {
  const { render, loadAction } = setup();
  vi.stubGlobal('navigator', { onLine: true });
  const { apiGet: actualGet } =
    await vi.importActual<typeof import('@/lib/http/client')>('@/lib/http/client');
  vi.mocked(apiGet).mockImplementation(actualGet);
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_path, { signal }: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
        }),
    ),
  );
  render();
  hooks.effects.forEach((effect) => effect());
  await vi.advanceTimersByTimeAsync(1);
  const done = render().value.complete('A', 'Sarah');
  expect(render().value.notice?.id).toBe('A');
  expect(render().value.count).toBe(1);
  await vi.advanceTimersByTimeAsync(2499);
  expect(loadAction).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await done;
  expect(loadAction).toHaveBeenCalledExactlyOnceWith('B');
  expect(render().children.props.children[2]).toBeNull();
});

it('uses the booking link added or changed in Settings during the same run', async () => {
  const { render } = setup();
  vi.stubGlobal('navigator', { onLine: true });
  vi.mocked(apiGet)
    .mockResolvedValueOnce({ booking: null })
    .mockResolvedValueOnce(syntheticBooking);
  vi.mocked(apiSend).mockResolvedValueOnce({ id: 'B' }).mockResolvedValueOnce({ id: 'C' });
  render();
  hooks.effects.forEach((effect) => effect());
  await vi.advanceTimersByTimeAsync(1);
  await render().value.complete('A', 'Sarah');
  expect(render().children.props.children[2]).toBeNull();
  await render().value.complete('B', 'Alex');
  const sheet = render().children.props.children[2].props;
  expect(sheet.person.link).toEqual(syntheticBooking.booking.link);
  await sheet.onNext();
  const changedLink = { kind: 'cal', calLink: 'demo/intro' };
  vi.mocked(apiGet).mockResolvedValueOnce({
    booking: { ...syntheticBooking.booking, link: changedLink },
  });
  await render().value.complete('C', 'Sam');
  expect(render().children.props.children[2].props.person.link).toEqual(changedLink);
});

it('applies background booking updates to their saved person and preserves a newer notice', async () => {
  const { render, data } = setup();
  vi.stubGlobal('navigator', { onLine: true });
  vi.mocked(apiGet)
    .mockResolvedValueOnce(syntheticBooking)
    .mockResolvedValueOnce({ booking: null });
  vi.mocked(apiSend).mockResolvedValueOnce({ id: 'B' }).mockResolvedValueOnce({ id: 'C' });
  render();
  hooks.effects.forEach((effect) => effect());
  await vi.advanceTimersByTimeAsync(1);
  await render().value.complete('A', 'Sarah', null, false, 'joined');
  const sheet = render().children.props.children[2].props;
  await sheet.onNext();
  sheet.onSaved({ reachable: true });
  expect(render().value.notice).toMatchObject({ id: 'joined' });
  await render().value.complete('B', 'Alex', null, false);
  sheet.onSaved({ booked: true });
  expect(render().value.notice).toMatchObject({ id: 'B' });
  expect(render().value.notice.booked).toBeUndefined();
  render().value.showSummary();
  const people = render().children.props.children[0].props.people;
  expect(people).toEqual([
    { id: 'joined', name: 'Sarah', reachable: true, booked: true },
    { id: 'B', name: 'Alex', reachable: false },
  ]);
  expect(JSON.parse(data.get('insignar:run:test:A:people')!)).toEqual(people);
});
it('Undo reopens the same LinkedIn draft even after a slow sync finishes on the next person', async () => {
  const { render } = setup(true);
  const { offlineStore } = await import('@/lib/offline/store');
  const draft = {
    owner: 'test',
    id: 'A',
    fields: { linkedin_url: 'https://www.linkedin.com/in/example-badge-413' },
    revision: 2,
    photos: [],
  };
  const read = vi.spyOn(offlineStore, 'get').mockResolvedValue(undefined);
  const ack = vi.spyOn(offlineStore, 'acknowledged').mockResolvedValue(undefined);
  try {
    render();
    hooks.effects.forEach((f) => f());
    await vi.advanceTimersByTimeAsync(1);
    await render().value.next('A', 'example badge 413', draft);
    const next = render().children.props.children[1].props.children;
    expect(next.key).not.toBe('A');
    hooks.effects.forEach((f) => f());
    await vi.advanceTimersByTimeAsync(1);
    expect(render().value.notice?.phone).toBe(true);
    ack.mockResolvedValue({ revision: 2, serverRevision: 2 });
    await vi.advanceTimersByTimeAsync(1500);
    const current = render();
    expect(current.children.props.children[1].props.children).toBe(next);
    expect(current.value.notice).toEqual({ id: 'A', name: 'example badge 413' });
    await current.value.undo();
    expect(render().children.props.children[0].props.synced).toEqual(draft);
    await render().value.next('A', 'example badge 413', draft);
    expect(render().children.props.children[1].props.children).toBe(next);
    expect(render().value.count).toBe(1);
    expect(apiSend).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    ack.mockRestore();
  }
});
it('keeps the same next form and recovery id while undo edits only A', async () => {
  const { data, render, loadAction, history } = setup();
  render();
  hooks.effects.forEach((f) => f());
  await vi.advanceTimersByTimeAsync(1);
  await render().value.next('A', 'First');
  const before = render();
  const b = before.children.props.children[1].props.children;
  expect(b.key).toBe('B');
  expect(before.value.notice).toEqual({ id: 'A', name: 'First' });
  await before.value.undo();
  const editing = render();
  expect(editing.children.props.children[0].key).toBe('A');
  expect(editing.children.props.children[1].props.mode).toBe('hidden');
  expect(data.get('insignar:run:test:A')).toBe('B');
  await editing.value.next('A', 'Corrected');
  await editing.value.next('A', 'Stale');
  const after = render();
  expect(after.children.props.children[1].props.mode).toBe('visible');
  expect(after.children.props.children[1].props.children).toBe(b);
  expect(after.value.notice).toBeNull();
  expect(loadAction.mock.calls).toEqual([['B'], ['A']]);
  expect(apiSend).toHaveBeenCalledOnce();
  expect(history.pushState).not.toHaveBeenCalled();
  expect(history.replaceState).not.toHaveBeenCalled();
});
it('files every new person in the chosen event before opening the form', async () => {
  const { render, loadAction } = setup(false, false, 'selected');
  vi.stubGlobal('navigator', { onLine: true });
  for (const [previous, id] of [
    ['A', 'B'],
    ['B', 'C'],
  ] as const) {
    vi.mocked(apiSend).mockResolvedValueOnce({ id }).mockResolvedValueOnce({});
    await render().value.next(previous, 'Saved');
    expect(apiSend).toHaveBeenLastCalledWith(
      '/api/sessions/' + id + '/event',
      'POST',
      { event_id: 'selected' },
      expect.anything(),
    );
    expect(loadAction).toHaveBeenLastCalledWith(id);
  }
});

it('retains the event and created id on the phone if filing times out', async () => {
  const { render, loadAction } = setup(false, false, 'selected');
  vi.stubGlobal('navigator', { onLine: true });
  render();
  hooks.effects.forEach((f) => f());
  await vi.advanceTimersByTimeAsync(1);
  vi.mocked(apiSend)
    .mockResolvedValueOnce({ id: 'B' })
    .mockRejectedValueOnce(new NetworkError(true));
  await render().value.next('A', 'First');
  expect(loadAction).not.toHaveBeenCalled();
  expect(render().children.props.children[1].props.children.props.person).toMatchObject({
    id: 'B',
    eventId: 'selected',
  });
});

it('expires Undo after six seconds', async () => {
  const { render } = setup();
  await render().value.next('A', 'First');
  render();
  hooks.effects.forEach((f) => f());
  await vi.advanceTimersByTimeAsync(5999);
  expect(render().value.notice?.id).toBe('A');
  await vi.advanceTimersByTimeAsync(1);
  expect(render().value.notice).toBeNull();
});
it('advances three offline people on a single camera stream', async () => {
  const { render, history } = setup();
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }));
  vi.stubGlobal('navigator', { onLine: false, mediaDevices: { getUserMedia } });
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn() });
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  render().value.enable(true);
  render();
  hooks.effects.forEach((f) => f());
  await vi.advanceTimersByTimeAsync(2);
  let id = 'A';
  for (const name of ['Ada', 'Ben', 'Cam']) {
    const draft = { owner: 'test', id, fields: { prospect_name: name }, revision: 1, photos: [] };
    await render().value.next(id, name, draft);
    const view = render();
    expect(view.value.notice?.phone).toBe(true);
    expect(view.value.picture).toBe(await getUserMedia.mock.results[0]!.value);
    id = view.children.props.children[1].props.children.key;
  }
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(apiSend).not.toHaveBeenCalled();
  expect(history.pushState).not.toHaveBeenCalled();
});
it('allows only one paid automatic read across Retake, sheet and step changes', () => {
  const { render } = setup();
  const paid = vi.fn();
  for (const action of ['Who', 'Retake', 'sheet open', 'sheet closed', 'Topics', 'Who']) {
    if (render().value.automatic('A')) paid(action);
  }
  expect(paid.mock.calls).toEqual([['Who']]);
  expect(render().value.automatic('B')).toBe(true);
});
it('keeps idle pause through taps and app switches until explicit resume', async () => {
  const { render } = setup();
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('window', new EventTarget());
  render().value.enable(true);
  render();
  hooks.effects.forEach((f) => f());
  await vi.advanceTimersByTimeAsync(120010);
  document.dispatchEvent(new Event('pointerdown'));
  window.dispatchEvent(new Event('pageshow'));
  expect(getUserMedia).toHaveBeenCalledOnce();
  render().value.resume();
  expect(getUserMedia).toHaveBeenCalledTimes(2);
});
it('offers Today when a recovered id cannot be loaded', async () => {
  const { render, data, loadAction } = setup();
  data.set('insignar:run:test:A', 'B');
  loadAction.mockRejectedValueOnce(new TypeError('offline'));
  render();
  hooks.effects.forEach((f) => f());
  await vi.advanceTimersByTimeAsync(1);
  expect(render().children.props.children[1]?.props?.href).toBe('/dashboard');
});
it('drives steady frames through Who/Topics and a sheet, then requires the shutter after Retake', async () => {
  const { render } = setup();
  const run = render().value;
  hooks.run = { ...run, picture: {} };
  const { CameraView } = await import('@/app/(app)/sessions/[id]/edit/camera');
  const data = Uint8ClampedArray.from({ length: 64 * 64 * 4 }, (_, i) => (i % 32 < 16 ? 0 : 255));
  const context = { drawImage: vi.fn(), getImageData: () => ({ data, width: 64, height: 64 }) };
  const canvas = {
    getContext: () => context,
    isConnected: true,
    closest: () => null,
    toBlob: (fn: (b: Blob) => void) => fn(new Blob(['photo'])),
  };
  const video = {
    videoWidth: 64,
    videoHeight: 64,
    readyState: 3,
    play: async () => {},
    pause: vi.fn(),
  };
  vi.stubGlobal('document', {
    createElement: () => canvas,
    querySelector: () => null,
    hidden: false,
  });
  const onPhoto = vi.fn();
  const base = hooks.index;
  let cleanup: unknown[] = [];
  function frame(active: boolean) {
    cleanup.forEach((f) => {
      if (typeof f === 'function') f();
    });
    hooks.index = base;
    hooks.effects = [];
    const view = CameraView({
      id: 'A',
      active,
      paid: true,
      small: false,
      onPhoto,
      onCode: vi.fn(),
      onRetake: vi.fn(),
    });
    const children = view.props.children;
    children[0].props.ref.current = video;
    children[1].props.ref.current = canvas;
    cleanup = hooks.effects.map((f) => f());
    return children.at(-1).props;
  }
  for (const active of [true, false, true, false, true]) {
    frame(active);
    await vi.advanceTimersByTimeAsync(330);
  }
  await vi.advanceTimersByTimeAsync(1800);
  expect(onPhoto).toHaveBeenCalledExactlyOnceWith(expect.any(File), true);
  const retake = frame(true);
  expect(retake.children).toBe('Retake');
  retake.onClick();
  for (const active of [false, true, false, true]) {
    frame(active);
    await vi.advanceTimersByTimeAsync(2000);
  }
  expect(onPhoto).toHaveBeenCalledOnce();
  frame(true).onClick();
  expect(onPhoto).toHaveBeenLastCalledWith(expect.any(File), false);
});
it('opening a local draft ignores any old server run at the same id', async () => {
  const { data, loadAction } = setup();
  data.set('insignar:run:test:A', 'B');
  CaptureRun({ owner: 'test', initial: 'A', closePhone: vi.fn(), children: <input />, loadAction });
  hooks.effects.forEach((f) => f());
  await vi.advanceTimersByTimeAsync(1);
  expect(loadAction).not.toHaveBeenCalled();
});

it('keeps a synced photo capture on the phone until the photos are cleared', async () => {
  const { render } = setup();
  const { offlineStore } = await import('@/lib/offline/store');
  const draft = { owner: 'test', id: 'A', fields: {}, revision: 1, photos: [] };
  const kept = {
    ...draft,
    lastError: 'photos_kept',
    photos: [{ purpose: 'business_card', blob: new Blob() }],
  };
  const read = vi
    .spyOn(offlineStore, 'get')
    .mockResolvedValue(kept as Awaited<ReturnType<typeof offlineStore.get>>);
  const ack = vi.spyOn(offlineStore, 'acknowledged').mockResolvedValue(undefined);
  try {
    render().value.record('A', 'First', draft);
    render();
    hooks.effects.forEach((f) => f());
    await vi.advanceTimersByTimeAsync(1);
    expect(render().value.notice).toMatchObject({ phone: true, photosKept: true });
    hooks.effects.forEach((f) => f());
    read.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(1500);
    expect(render().value.notice).toEqual({ id: 'A', name: 'First' });
  } finally {
    read.mockRestore();
    ack.mockRestore();
  }
});

it('keeps a newer phone revision pending when an older one was acknowledged', async () => {
  const { render } = setup();
  const { offlineStore } = await import('@/lib/offline/store');
  const draft = { owner: 'test', id: 'A', fields: {}, revision: 1, photos: [] };
  const local = { ...draft, revision: 2 };
  const read = vi.spyOn(offlineStore, 'get').mockResolvedValue(local as never);
  const ack = vi
    .spyOn(offlineStore, 'acknowledged')
    .mockResolvedValue({ revision: 1, serverRevision: 1 });
  try {
    render().value.record('A', 'First', draft);
    render();
    hooks.effects.forEach((f) => f());
    await vi.advanceTimersByTimeAsync(1);
    expect(render().value.notice).toMatchObject({ phone: true });
    hooks.effects.forEach((f) => f());
    read.mockResolvedValue(undefined);
    ack.mockResolvedValue({ revision: 2, serverRevision: 2 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(render().value.notice).toEqual({ id: 'A', name: 'First' });
  } finally {
    read.mockRestore();
    ack.mockRestore();
  }
});

it('opens a saved person over an unfinished run and restores the saved count', async () => {
  const { data, loadAction } = setup();
  data.set('insignar:run:test:A', 'B');
  data.set('insignar:run:test:A:people', JSON.stringify([{ id: 'A', name: 'Sam' }]));
  function render() {
    hooks.index = 0;
    hooks.effects = [];
    return CaptureRun({
      owner: 'test',
      initial: 'A',
      resumeCapture: false,
      children: <input key="A" />,
      loadAction,
    }).props;
  }
  render();
  hooks.effects.forEach((f) => f());
  await vi.advanceTimersByTimeAsync(1);
  expect(loadAction).not.toHaveBeenCalled();
  expect(render().value.count).toBe(1);
  expect(data.get('insignar:run:test:A')).toBe('B');
});
