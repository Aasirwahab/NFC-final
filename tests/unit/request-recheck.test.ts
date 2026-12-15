import { beforeEach, expect, it, vi } from 'vitest';

const apiGet = vi.hoisted(() => vi.fn());
vi.mock('@/lib/http/client', () => ({ apiGet }));

import { recheckRequest } from '@/lib/browser/request-recheck';

const drawn = { id: 'r1', sessionId: 's1', channel: 'whatsapp' as const, contact: '+447700900123' };
const open = { ...drawn, kind: 'details', bestTime: null };

beforeEach(() => {
  apiGet.mockReset();
});

it('returns the fresh row when the exact request is still open, asking for this session only', async () => {
  apiGet.mockResolvedValue({ requests: [open] });
  expect(await recheckRequest(drawn)).toEqual(open);
  expect(apiGet).toHaveBeenCalledWith('/api/requests?contact=s1');
});

it('refuses a request withdrawn after the page was drawn', async () => {
  apiGet.mockResolvedValue({ requests: [] });
  expect(await recheckRequest(drawn)).toBeNull();
});

it('refuses a request replaced after the page was drawn (a new id, or a new channel or contact)', async () => {
  apiGet.mockResolvedValue({ requests: [{ ...open, id: 'r2' }] });
  expect(await recheckRequest(drawn)).toBeNull();
  apiGet.mockResolvedValue({ requests: [{ ...open, channel: 'email' }] });
  expect(await recheckRequest(drawn)).toBeNull();
  apiGet.mockResolvedValue({ requests: [{ ...open, contact: '+447700900999' }] });
  expect(await recheckRequest(drawn)).toBeNull();
});

it('lets a failed check throw, so nothing opens on a guess', async () => {
  apiGet.mockRejectedValue(new Error('offline'));
  await expect(recheckRequest(drawn)).rejects.toThrow('offline');
});
