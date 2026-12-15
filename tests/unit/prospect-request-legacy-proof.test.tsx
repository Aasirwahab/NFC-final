import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

const apiGet = vi.hoisted(() => vi.fn(() => new Promise(() => undefined)));
vi.mock('@/lib/http/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/http/client')>()),
  apiGet,
}));
// Static rendering skips effects: run them as the browser would.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useEffect: (fn: () => void) => void fn() };
});

import { ProspectRequest } from '@/app/c/[code]/prospect-request';

it('reads the request on mount even without a readable proof flag (pre-v0.3 cookies)', () => {
  renderToStaticMarkup(
    <ProspectRequest code="ABCDEFGH" first="Sam" channels={['email']} footer={null} />,
  );
  expect(apiGet).toHaveBeenCalledWith('/api/landing/ABCDEFGH/answers/request');
});
