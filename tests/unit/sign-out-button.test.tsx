import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ state: 'ready', clear: vi.fn(async () => {}) }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: () => [h.state, (next: string) => (h.state = next)],
}));
vi.mock('next/navigation', () => ({ unstable_rethrow: () => {} }));
vi.mock('@/lib/browser/scan-backup', () => ({ forgetScan: async () => {} }));
vi.mock('@/lib/capture/phone-owner', () => ({
  clearPhone: h.clear,
  signOutWithDeadline: (run: () => Promise<void>) => run(),
}));
import { SignOutButton } from '@/components/sign-out-button';

const win: { insignarClosing?: boolean } = {};
const removeItem = vi.fn();
beforeEach(() => {
  h.state = 'ready';
  h.clear.mockClear();
  removeItem.mockClear();
  delete win.insignarClosing;
  vi.stubGlobal('window', win);
  vi.stubGlobal('localStorage', { 'insignar:draft:one': 'words', removeItem });
});
afterEach(() => vi.unstubAllGlobals());

async function press(online: boolean, action: () => Promise<void>) {
  vi.stubGlobal('navigator', { onLine: online });
  const form = SignOutButton({ action }) as ReactElement<{
    onSubmit: (event: { preventDefault: () => void }) => Promise<void>;
  }>;
  await form.props.onSubmit({ preventDefault: () => {} });
  return renderToStaticMarkup(SignOutButton({ action }));
}

it('clears nothing and does not cover the app with no signal', async () => {
  const action = vi.fn(async () => {});
  const html = await press(false, action);
  expect(action).not.toHaveBeenCalled();
  expect(h.clear).not.toHaveBeenCalled();
  expect(removeItem).not.toHaveBeenCalled();
  expect(win.insignarClosing).toBeUndefined();
  expect(html).toContain('No signal');
  expect(html).not.toContain('fixed');
});
it('offers a way back when sign out fails', async () => {
  const html = await press(true, async () => {
    throw new Error('down');
  });
  expect(removeItem).toHaveBeenCalledWith('insignar:draft:one');
  expect(html).toContain('Retry');
  expect(html).toContain('Stay signed in');
});
