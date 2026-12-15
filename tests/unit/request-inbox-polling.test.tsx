import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

const poll = vi.hoisted(() => vi.fn(() => () => undefined));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/browser/request-poll', () => ({ pollRequests: poll }));
// Static rendering skips effects: run them as the browser would.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useEffect: (fn: () => void) => void fn() };
});

import { ProspectRequestInbox } from '@/components/prospect-request-inbox';
import type { RepRequest } from '@/lib/db/requests';

const row = (id: string): RepRequest => ({
  id,
  sessionId: 's1',
  kind: 'call',
  channel: 'call',
  contact: '+447700900123',
  bestTime: null,
  prospectName: 'Mei',
  repFullName: 'Sam',
  businessName: null,
  eventName: null,
  pagePath: '/c/ABC',
  createdAt: '2026-12-10T10:00:00Z',
});

beforeEach(() => poll.mockClear());

it.each([0, 1, 2])('keeps polling the session at %i open requests', (count) => {
  const html = renderToStaticMarkup(
    <ProspectRequestInbox
      initial={Array.from({ length: count }, (_, i) => row(`r${i}`))}
      sessionId="s1"
      showAbove={1}
    />,
  );
  expect(poll).toHaveBeenCalledTimes(1);
  expect(poll.mock.calls[0]).toEqual([
    expect.stringContaining('contact=s1'),
    expect.any(Function),
    expect.objectContaining({ immediate: false }),
  ]);
  // The list itself shows only for several asks: the dock handles one.
  expect(html.includes('Contact requests')).toBe(count > 1);
});
