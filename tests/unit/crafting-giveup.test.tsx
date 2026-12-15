import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ effects: [] as (() => unknown)[], get: vi.fn() }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (fn: () => unknown) => void h.effects.push(fn),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/http/client', () => ({ apiGet: h.get }));
import { Crafting } from '@/app/c/[code]/crafting';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { visibilityState: 'visible' });
  h.effects = [];
  h.get.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('a read still in flight at give-up does not schedule another', async () => {
  renderToStaticMarkup(createElement(Crafting, { code: 'ABCDEFGH', fallbackPitch: 'x' }));
  let finish!: (v: { status: string }) => void;
  h.get.mockImplementation(() => new Promise((r) => (finish = r)));
  h.effects[0]!();
  await vi.advanceTimersByTimeAsync(3000); // first read starts and hangs
  expect(h.get).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(90_000); // give-up fires while it is in flight
  finish({ status: 'working' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.get).toHaveBeenCalledTimes(1);
});
