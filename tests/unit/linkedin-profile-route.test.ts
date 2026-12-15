import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  client: null as null | ((q: string) => Promise<unknown>),
  rate: vi.fn(),
  budget: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/search/server', () => ({ searchClient: () => mocks.client }));
vi.mock('@/lib/security/rate-limit', () => ({ checkRateLimit: mocks.rate }));
vi.mock('@/lib/security/budget', () => ({ spendDailyBudget: mocks.budget }));

import { SearchUnavailableError } from '@/lib/search/types';
import { POST } from '@/app/api/lookup/linkedin-profile/route';

const call = (body: unknown) =>
  POST(
    new Request('http://localhost/api/lookup/linkedin-profile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  mocks.client = mocks.search as never;
  mocks.rate.mockResolvedValue({ allowed: true });
  mocks.budget.mockResolvedValue(null);
});

describe('POST /api/lookup/linkedin-profile', () => {
  it('returns the parsed profile from one search', async () => {
    mocks.search.mockResolvedValue([
      {
        url: 'https://www.linkedin.com/in/ali-hassan',
        title: 'Ali Hassan - Chief Financial Officer at Inntelo AI - LinkedIn',
        snippet: '',
      },
    ]);
    const response = await call({ url: 'https://www.linkedin.com/in/ali-hassan' });
    expect(response.status).toBe(200);
    expect((await response.json()).profile).toMatchObject({
      name: 'Ali Hassan',
      title: 'Chief Financial Officer',
      company: 'Inntelo AI',
    });
    expect(mocks.search).toHaveBeenCalledTimes(1);
    expect(mocks.rate).toHaveBeenCalledWith('lookup', 'u1');
    expect(mocks.budget).toHaveBeenCalledWith('u1', 'lookups');
  });

  it('returns profile null when no result is that profile', async () => {
    mocks.search.mockResolvedValue([
      { url: 'https://www.linkedin.com/in/someone-else', title: 'Sam - Acme', snippet: '' },
    ]);
    const response = await call({ url: 'https://www.linkedin.com/in/ali-hassan' });
    expect(response.status).toBe(200);
    expect((await response.json()).profile).toBeNull();
  });

  it('refuses a link that is not a LinkedIn profile, without searching or spending', async () => {
    for (const url of ['https://example.com/in/ali', 'https://www.linkedin.com/company/x', 'x']) {
      expect((await call({ url })).status).toBe(400);
    }
    expect((await call({})).status).toBe(400);
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.budget).not.toHaveBeenCalled();
  });

  it('returns 400 for a malformed JSON body, without searching', async () => {
    const response = await POST(
      new Request('http://localhost/api/lookup/linkedin-profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not json',
      }),
    );
    expect(response.status).toBe(400);
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it('says so when search is not configured', async () => {
    mocks.client = null;
    expect((await call({ url: 'https://www.linkedin.com/in/ali' })).status).toBe(501);
  });

  it('returns 429 when rate limited, and does not search', async () => {
    mocks.rate.mockResolvedValue({ allowed: false });
    expect((await call({ url: 'https://www.linkedin.com/in/ali' })).status).toBe(429);
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it('returns the budget response when the daily budget is spent, and does not search', async () => {
    mocks.budget.mockResolvedValue(new Response('{"error":"daily_limit"}', { status: 429 }));
    expect((await call({ url: 'https://www.linkedin.com/in/ali' })).status).toBe(429);
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it('returns 502 when the search vendor is down', async () => {
    mocks.search.mockRejectedValue(new SearchUnavailableError());
    expect((await call({ url: 'https://www.linkedin.com/in/ali' })).status).toBe(502);
  });
});
