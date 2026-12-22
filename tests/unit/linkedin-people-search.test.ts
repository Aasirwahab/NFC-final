import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDecisionClient, type DecisionClient } from '@/lib/decisions/client';
import { findLinkedInProfile } from '@/lib/lookup/linkedin';
import { SearchUnavailableError, type SearchFn, type SearchResult } from '@/lib/search/types';

const match = {
  url: 'https://www.linkedin.com/in/fictional-mira-1',
  title: 'Mira Fenlock - Director - Ember Kite',
  snippet: '',
};
const input = { name: 'Mira Fenlock', company: 'Ember Kite' };
const strongPick: DecisionClient['pick'] = async () =>
  ({ choice: 'same_company', confidence: 0.99, probabilities: { same_company: 0.99 } }) as never;
const judge = { pick: strongPick, yes: async () => null };
const hang = () => new Promise<never>(() => undefined);
const empty = async () => [];

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('LinkedIn people search', () => {
  it('starts people search alongside the existing queries and merges profiles without recommending a namesake tie', async () => {
    const search = vi.fn<SearchFn>().mockResolvedValueOnce([match]).mockResolvedValueOnce([]);
    const peopleSearch = vi.fn(async () => [
      { ...match, url: match.url + '/?source=people', snippet: 'Director at Ember Kite.' },
      { ...match, url: 'https://www.linkedin.com/in/fictional-mira-2' },
      { ...match, url: 'https://www.linkedin.com/company/ember-kite' },
      { ...match, title: 'Vera Fenlock - Director - Ember Kite', url: match.url + '-other' },
    ]);
    const lookup = findLinkedInProfile({ ...input, search, peopleSearch, decision: judge });
    expect(search).toHaveBeenCalledTimes(2);
    expect(peopleSearch).toHaveBeenCalledTimes(1);
    const found = await lookup;
    expect(found.candidates.map((c) => c.url)).toEqual([
      match.url,
      'https://www.linkedin.com/in/fictional-mira-2',
    ]);
    expect(found.candidates[0]?.snippet).toBe('Director at Ember Kite.');
    expect(found.likelyUrl).toBeNull();
  });

  it('cuts the first wave off at three seconds, cancels the slow query and never recommends Likely', async () => {
    const cancelled = vi.fn();
    const search: SearchFn = (query, options) => {
      if (!query.startsWith('site:')) return Promise.resolve([match]);
      options?.signal?.addEventListener('abort', cancelled);
      return hang();
    };
    const done = vi.fn();
    const lookup = findLinkedInProfile({
      ...input,
      search,
      peopleSearch: empty,
      decision: judge,
    }).then(done);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledWith(
      expect.objectContaining({
        candidates: [expect.objectContaining({ url: match.url })],
        likelyUrl: null,
      }),
    );
    await lookup;
  });

  it('returns ordinary candidates without Likely when people search fails', async () => {
    const peopleSearch = vi.fn().mockRejectedValue(new SearchUnavailableError());
    const found = await findLinkedInProfile({
      ...input,
      search: async () => [match],
      peopleSearch,
      decision: judge,
    });
    expect(peopleSearch).toHaveBeenCalledOnce();
    expect(found.candidates[0]?.url).toBe(match.url);
    expect(found.likelyUrl).toBeNull();
  });

  it('finds a romanised profile and redacts both name forms before judging', async () => {
    const seen: string[] = [];
    const pick: DecisionClient['pick'] = (request) => {
      seen.push(request.state);
      return strongPick(request);
    };
    const peopleSearch = vi.fn(async () => [
      {
        ...match,
        title: 'Nira Kovalen - Director - Ember Kite',
        snippet: 'Nira Kovalen (Нира Ковален) leads Ember Kite.',
      },
    ]);
    const found = await findLinkedInProfile({
      ...input,
      name: 'Нира Ковален',
      altName: 'Nira Kovalen',
      search: empty,
      peopleSearch,
      decision: { ...judge, pick },
    });
    expect(peopleSearch).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Нира Ковален', altName: 'Nira Kovalen' }),
      expect.anything(),
    );
    expect(found.likelyUrl).toBe(match.url);
    const state = seen[0];
    expect(state).toContain('Ember Kite');
    expect(state).not.toMatch(/Nira|Kovalen|Нира|Ковален/i);
  });

  it('preserves completed judgements but cancels pending ones at the five-second ceiling', async () => {
    const cancelled = vi.fn();
    const pick: DecisionClient['pick'] = (request, signal) => {
      if (!request.state.includes('Analyst')) return strongPick(request);
      signal?.addEventListener('abort', cancelled);
      return hang();
    };
    const search = async () => [
      match,
      { ...match, title: 'Mira Fenlock - Analyst', url: match.url + '-other' },
    ];
    const done = vi.fn();
    const lookup = findLinkedInProfile({
      ...input,
      search,
      peopleSearch: empty,
      decision: { ...judge, pick },
    }).then(done);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledWith(
      expect.objectContaining({
        candidates: [
          expect.objectContaining({ url: match.url, label: 'exact_match' }),
          expect.objectContaining({ url: match.url + '-other' }),
        ],
        likelyUrl: null,
      }),
    );
    await lookup;
  });

  it('skips looser searches with less than 1.5 seconds remaining', async () => {
    const start = Date.now();
    const search = vi.fn<SearchFn>(async () => [
      { ...match, title: 'Miro Fenlock - Director - Ember Kite' },
    ]);
    const peopleSearch = async () => {
      vi.setSystemTime(start + 3_501);
      return [];
    };
    // A close name triggers the loose wave, and can clear this configured threshold.
    const lookup = { ...input, search, decision: judge, likelyMin: 0.65 };
    const skipped = await findLinkedInProfile({ ...lookup, peopleSearch });
    expect(search).toHaveBeenCalledTimes(2);
    expect(skipped.candidates[0]).toMatchObject({ url: match.url, label: 'exact_match' });
    expect(skipped.likelyUrl).toBeNull();
    expect((await findLinkedInProfile({ ...lookup, peopleSearch: empty })).likelyUrl).toBe(
      match.url,
    );
  });

  it.each(['transport', 'timeout', 'bad response', 'bad probabilities', 'other', 'null opinion'])(
    'distinguishes a second candidate judgement of %s from a complete lookup',
    async (outcome) => {
      const decision = createDecisionClient(
        async (request) => {
          if (!String(request.state).includes('Analyst')) {
            return {
              answers: {
                answer: {
                  choice: 'same_company',
                  confidence: 0.99,
                  probabilities: { same_company: 0.99 },
                },
              },
            };
          }
          if (outcome === 'transport') throw new TypeError('fictional transport error');
          if (outcome === 'timeout') throw new DOMException('fictional timeout', 'TimeoutError');
          if (outcome === 'bad response') return { answers: {} };
          if (outcome === 'bad probabilities') {
            return {
              answers: { answer: { choice: 'other', confidence: 0.99, probabilities: 'invalid' } },
            };
          }
          if (outcome === 'null opinion') return { answers: { answer: null } };
          return { answers: { answer: { choice: 'other', confidence: 0.99 } } };
        },
        { model: 'fictional/model' },
      );
      const search = async () => [
        match,
        { ...match, title: 'Mira Fenlock - Analyst', url: match.url + '-other' },
      ];
      const result = await findLinkedInProfile({ ...input, search, peopleSearch: empty, decision });
      expect(result.candidates[0]).toMatchObject({ url: match.url, label: 'exact_match' });
      expect(result.likelyUrl).toBe(['other', 'null opinion'].includes(outcome) ? match.url : null);
      const legacy = await findLinkedInProfile({ ...input, search, decision });
      expect(legacy.likelyUrl).toBe(match.url);
    },
  );

  it.each([true, false])(
    'tracks malformed industry judgements (malformed=%s)',
    async (malformed) => {
      const decision = createDecisionClient(
        async (request) => {
          if (String(request.state).includes('Industry:')) {
            return { answers: { answer: { noul: malformed ? 'invalid' : null } } };
          }
          return {
            answers: {
              answer: String(request.state).includes('Analyst')
                ? { choice: 'other', confidence: 0.99 }
                : {
                    choice: 'same_company',
                    confidence: 0.99,
                    probabilities: { same_company: 0.99 },
                  },
            },
          };
        },
        { model: 'fictional/model' },
      );
      const result = await findLinkedInProfile({
        ...input,
        context: { niche: 'fictional kites' },
        search: async () => [
          match,
          { ...match, title: 'Mira Fenlock - Analyst', url: match.url + '-other' },
        ],
        peopleSearch: empty,
        decision,
      });
      expect(result.candidates[0]).toMatchObject({ url: match.url, label: 'exact_match' });
      expect(result.likelyUrl).toBe(malformed ? null : match.url);
    },
  );

  it('keeps both original waves, cancellation and 12s/20s timings with the switch off', async () => {
    const search = vi.fn<SearchFn>().mockResolvedValueOnce([]).mockImplementation(hang);
    const done = vi.fn();
    const lookup = findLinkedInProfile({ ...input, search, decision: null }).then(done);
    expect(search.mock.calls).toEqual([
      [
        '"Mira Fenlock" "Ember Kite" LinkedIn',
        { count: 10, signal: expect.any(AbortSignal), onAnswer: expect.any(Function) },
      ],
      [
        'site:linkedin.com/in "Mira Fenlock" "Ember Kite"',
        { count: 10, signal: expect.any(AbortSignal), onAnswer: expect.any(Function) },
      ],
    ]);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(search).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(search.mock.calls.slice(2)).toEqual([
      [
        'site:linkedin.com/in "Mira Fenlock"',
        { count: 10, signal: expect.any(AbortSignal), onAnswer: expect.any(Function) },
      ],
      [
        'site:linkedin.com/in Mira Fenlock',
        { count: 10, signal: expect.any(AbortSignal), onAnswer: expect.any(Function) },
      ],
      [
        'site:linkedin.com/in "fenlock" mira Ember Kite',
        { count: 10, signal: expect.any(AbortSignal), onAnswer: expect.any(Function) },
      ],
    ]);
    await vi.advanceTimersByTimeAsync(7_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledWith({ candidates: [], likelyUrl: null, status: 'partial' });
    await lookup;
  });

  it('moves on immediately when the first wave settles and starts the looser wave', async () => {
    const search = vi.fn<SearchFn>().mockResolvedValue([]);
    const peopleSearch = vi.fn<() => Promise<SearchResult[]>>(empty);
    const lookup = findLinkedInProfile({ ...input, search, peopleSearch, decision: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(peopleSearch).toHaveBeenCalledOnce();
    expect(search).toHaveBeenCalledTimes(5);
    await expect(lookup).resolves.toEqual({ candidates: [], likelyUrl: null, status: 'complete' });
  });

  it('gives the looser wave only the time remaining after a slow first wave', async () => {
    const cancelled = vi.fn();
    const search = vi
      .fn<SearchFn>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([match])
      .mockImplementation((_query, options) => {
        options?.signal?.addEventListener('abort', cancelled);
        return hang();
      });
    const peopleSearch = () =>
      new Promise<SearchResult[]>((resolve) => {
        setTimeout(() => resolve([]), 2_900);
      });
    const done = vi.fn();
    const lookup = findLinkedInProfile({ ...input, search, peopleSearch, decision: judge }).then(
      done,
    );
    await vi.advanceTimersByTimeAsync(4_999);
    expect(search).toHaveBeenCalledTimes(5);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cancelled).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledWith(
      expect.objectContaining({
        candidates: [expect.objectContaining({ url: match.url })],
        likelyUrl: null,
      }),
    );
    await lookup;
  });
});
