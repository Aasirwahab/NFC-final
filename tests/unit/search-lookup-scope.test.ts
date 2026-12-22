import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  after: vi.fn(),
  read: vi.fn(),
  record: vi.fn(),
  mark: vi.fn(),
  call: vi.fn(),
}));
vi.mock('next/server', () => ({ after: m.after }));
vi.mock('@/lib/search/state', () => ({
  readProviderStates: m.read,
  recordProviderOutcome: m.record,
  markRealSearch: m.mark,
}));
vi.mock('@/lib/http/fixed-api', () => ({ callFixedApi: m.call }));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));

import { findLinkedInProfile } from '@/lib/lookup/linkedin';
import { exaPeopleSearch, serperSearch, withFallback } from '@/lib/search/providers';

const lookup = () =>
  findLinkedInProfile({
    name: 'Mira Starling',
    search: withFallback(serperSearch('fictional-key')),
    peopleSearch: exaPeopleSearch('fictional-key'),
    decision: null,
  });

beforeEach(() => {
  vi.resetAllMocks();
  m.read.mockResolvedValue([null, null]);
  m.mark.mockResolvedValue('OK');
  m.record.mockResolvedValue(0);
  m.call.mockResolvedValue({ organic: [], results: [] });
});

it('shares one read across all queries and defers bookkeeping until after the response', async () => {
  expect((await lookup()).status).toBe('complete');
  expect(m.read).toHaveBeenCalledExactlyOnceWith(['serper', 'exa_people']);
  expect(m.record).not.toHaveBeenCalled();
  expect(m.after).toHaveBeenCalledOnce();
  await m.after.mock.calls[0]![0]();
  expect(m.record).toHaveBeenCalledTimes(m.call.mock.calls.length);
  expect(m.mark).toHaveBeenCalledOnce();
});

it('skips Redis writes after a read times out', async () => {
  m.read.mockResolvedValueOnce(null);
  expect((await lookup()).status).toBe('complete');
  await m.after.mock.calls[0]![0]();
  expect(m.read).toHaveBeenCalledOnce();
  expect(m.record).not.toHaveBeenCalled();
  expect(m.mark).not.toHaveBeenCalled();
});

it('awaits writes without a request scope and stops at the first Redis write timeout', async () => {
  m.after.mockImplementation(() => {
    throw new Error('No request scope');
  });
  m.record.mockResolvedValueOnce(null);
  await lookup();
  expect(m.record).toHaveBeenCalledOnce();
});
