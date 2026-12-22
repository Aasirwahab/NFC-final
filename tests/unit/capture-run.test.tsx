import { afterEach, expect, it, vi } from 'vitest';
import { CaptureRun } from '@/app/(app)/sessions/[id]/edit/run';
import { apiSend } from '@/lib/http/client';

// Drive only the owner's commits. Its loader returns distinct keyed forms as the server does.
const hooks = vi.hoisted(() => ({
  index: 0,
  state: [] as unknown[],
  effects: [] as (() => void)[],
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useCallback: (fn: unknown) => fn,
  useEffect: (effect: () => void) => hooks.effects.push(effect),
  useRef: (current: unknown) => (hooks.state[hooks.index++] ??= { current }),
  useState: (initial: unknown) => {
    const slot = hooks.index++;
    if (!(slot in hooks.state))
      hooks.state[slot] = typeof initial === 'function' ? initial() : initial;
    return [hooks.state[slot], (v: unknown) => (hooks.state[slot] = v)];
  },
}));
vi.mock('@/lib/http/client', () => ({ apiSend: vi.fn() }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  hooks.state = [];
});
function setup() {
  vi.useFakeTimers();
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, v: string) => data.set(key, v),
  });
  const history = { pushState: vi.fn(), replaceState: vi.fn() };
  vi.stubGlobal('history', history);
  const loadAction = vi.fn(async (id: string) => <input key={id} defaultValue={id} />);
  const render = () => {
    hooks.index = 0;
    hooks.effects = [];
    return CaptureRun({ owner: 'test', initial: 'A', loadAction, children: <input key="A" /> })
      .props;
  };
  vi.mocked(apiSend).mockResolvedValue({ id: 'B' });
  return { data, render, loadAction, history };
}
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
