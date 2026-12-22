import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/http/fixed-api', () => ({ callFixedApi: vi.fn() }));

import { callFixedApi } from '@/lib/http/fixed-api';
import { findLinkedInProfile } from '@/lib/lookup/linkedin';
import {
  exaQuery,
  exaSearch,
  serpApiSearch,
  serperSearch,
  withFallback,
} from '@/lib/search/providers';
import { SearchUnavailableError, type SearchFn } from '@/lib/search/types';

const mocked = vi.mocked(callFixedApi);

afterEach(() => {
  mocked.mockReset();
  vi.restoreAllMocks();
});

describe('a vendor failure is not "nothing found"', () => {
  it('throws unavailable when the vendor rejects the key, and logs the status but never the key', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocked.mockRejectedValue(
      Object.assign(new Error('HTTP 401'), { reason: 'status', status: 401 }),
    );
    await expect(serperSearch('secret-key-123')('q')).rejects.toBeInstanceOf(
      SearchUnavailableError,
    );
    const logged = String(warn.mock.calls[0]?.[0]);
    expect(logged).toContain('"status":401');
    expect(logged).not.toContain('secret-key-123');
  });

  it('throws unavailable on a timeout for every vendor', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocked.mockRejectedValue(Object.assign(new Error('slow'), { reason: 'timeout' }));
    await expect(serpApiSearch('k')('q')).rejects.toBeInstanceOf(SearchUnavailableError);
  });

  it('still returns [] when the vendor answered with no results', async () => {
    mocked.mockResolvedValue({ organic: [] });
    await expect(serperSearch('k')('q')).resolves.toEqual([]);
  });
});

describe('exa', () => {
  it('turns site: into includeDomains, since Exa has no site operator', () => {
    expect(exaQuery('site:linkedin.com/in "Jane Smith" "Acme"')).toEqual({
      text: '"Jane Smith" "Acme"',
      domains: ['linkedin.com/in'],
    });
    expect(exaQuery('"Acme" LinkedIn')).toEqual({ text: '"Acme" LinkedIn', domains: [] });
  });

  it('sends the key in a header and maps results, highlights as the snippet', async () => {
    mocked.mockResolvedValue({
      results: [
        {
          url: 'https://www.linkedin.com/in/jane-smith',
          title: 'Jane Smith - Director - Acme | LinkedIn',
          highlights: ['Director at Acme.', 'London.'],
        },
        { url: 'http://insecure.example', title: 'dropped' },
      ],
    });
    const results = await exaSearch('k')('site:linkedin.com/in "Jane Smith"', { count: 5 });
    expect(results).toEqual([
      {
        url: 'https://www.linkedin.com/in/jane-smith',
        title: 'Jane Smith - Director - Acme | LinkedIn',
        snippet: 'Director at Acme. London.',
      },
    ]);
    const call = mocked.mock.calls[0]![0];
    expect(call.url).toBe('https://api.exa.ai/search');
    expect(call.headers).toEqual({ 'x-api-key': 'k' });
    expect(call.body).toMatchObject({
      query: '"Jane Smith"',
      numResults: 5,
      includeDomains: ['linkedin.com/in'],
    });
  });

  it('throws unavailable on a bad key', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocked.mockRejectedValue(
      Object.assign(new Error('HTTP 401'), { reason: 'status', status: 401 }),
    );
    await expect(exaSearch('k')('q')).rejects.toBeInstanceOf(SearchUnavailableError);
  });
});

describe('withFallback and failures', () => {
  const found: SearchFn = async () => [{ url: 'https://a.example', title: 't', snippet: 's' }];
  const empty: SearchFn = async () => [];
  const down: SearchFn = async () => {
    throw new SearchUnavailableError();
  };

  it('uses the second search when the first is down', async () => {
    expect(await withFallback(down, found)!('q')).toHaveLength(1);
  });

  it('reaches a third search when the first two are down', async () => {
    expect(await withFallback(down, down, found)!('q')).toHaveLength(1);
    await expect(withFallback(down, down, down)!('q')).rejects.toBeInstanceOf(
      SearchUnavailableError,
    );
  });

  it('reports unavailable only when every search failed', async () => {
    await expect(withFallback(down, down)!('q')).rejects.toBeInstanceOf(SearchUnavailableError);
  });

  it('marks an empty answer partial when the other vendor was down', async () => {
    expect(await withFallback(down, empty)!('q')).toMatchObject({ partial: true });
  });

  it('does not hide an unexpected error', async () => {
    const broken: SearchFn = async () => {
      throw new Error('bug');
    };
    await expect(withFallback(broken, found)!('q')).rejects.toThrow('bug');
  });
});

describe('LinkedIn lookup with one failing query', () => {
  const profile = {
    url: 'https://www.linkedin.com/in/sam-patel-1a2b3c',
    title: 'Sam Patel - Founder - Brightpath | LinkedIn',
    snippet: 'Brightpath Web. Leeds.',
  };
  const down: SearchFn = async () => {
    throw new SearchUnavailableError();
  };
  const run = (search: SearchFn) =>
    findLinkedInProfile({ search, decision: null, name: 'Sam Patel', company: 'Brightpath Web' });

  it('uses the scoped query when the plain one fails', async () => {
    const search: SearchFn = async (q) => (q.startsWith('site:') ? [profile] : down(q));
    const lookup = await run(search);
    expect(lookup.candidates).toHaveLength(1);
  });

  it('marks lookup partial when the plain query answered empty and the scoped one failed', async () => {
    const search: SearchFn = async (q) => (q.startsWith('site:') ? down(q) : []);
    const lookup = await run(search);
    expect(lookup).toMatchObject({ candidates: [], status: 'partial' });
  });

  it('is unavailable only when both queries failed', async () => {
    await expect(run(down)).rejects.toBeInstanceOf(SearchUnavailableError);
  });
});
