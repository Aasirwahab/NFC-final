import { NetworkError } from '@/lib/http/client';

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyFailure,
  emptyText,
  failureText,
  profileSearchable,
  LookupTimeoutError,
  profileBadge,
  LINKEDIN_LOOKUP_TIMEOUT_MS,
  LOOKUP_TIMEOUT_MS,
  resultsStillWanted,
  shouldSearchOnBlur,
  withTimeout,
} from '@/lib/lookup/picker-state';

afterEach(() => vi.useRealTimers());

describe('failure wording', () => {
  it('tells apart too many searches, search down, and too slow', () => {
    expect(classifyFailure(Object.assign(new Error('rate_limited'), { status: 429 }))).toBe(
      'rate_limited',
    );
    expect(classifyFailure(Object.assign(new Error('search_unavailable'), { status: 502 }))).toBe(
      'unavailable',
    );
    expect(
      classifyFailure(Object.assign(new Error('search_not_configured'), { status: 501 })),
    ).toBe('unavailable');
    expect(classifyFailure(new TypeError('Failed to fetch'))).toBe('unavailable');
    expect(classifyFailure(new LookupTimeoutError())).toBe('timeout');
    expect(failureText('rate_limited')).toBe('Too many searches. Wait a minute or type it in.');
    expect(failureText('unavailable')).toBe(
      'Search is down. Your details are kept. Scan their QR or paste their link.',
    );
    expect(failureText('timeout')).toBe('Taking too long. Type it in, or try again.');
  });

  it('names the query when nothing is found', () => {
    expect(emptyText('Sarah Lee at Acme')).toBe('Nothing found for Sarah Lee at Acme. Type it in.');
  });
});

describe('withTimeout', () => {
  it('gives up after the cut-off and ignores the late answer', async () => {
    vi.useFakeTimers();
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 20_000));
    const result = withTimeout(slow, 10_000);
    const caught = result.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await caught).toBeInstanceOf(LookupTimeoutError);
  });

  it('passes a fast answer through', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 10_000)).resolves.toBe('ok');
  });
});

describe('search on leaving a field', () => {
  const base = { enabled: true, filled: false, query: 'Sarah Lee', lastQuery: null };
  it('searches a new question once', () => {
    expect(shouldSearchOnBlur(base)).toBe(true);
    expect(shouldSearchOnBlur({ ...base, lastQuery: 'Sarah Lee' })).toBe(false);
  });
  it('stays quiet when disabled or filled', () => {
    expect(shouldSearchOnBlur({ ...base, enabled: false })).toBe(false);
    expect(shouldSearchOnBlur({ ...base, filled: true })).toBe(false);
  });
  it('asks the new question even while an older one is still running', () => {
    expect(
      shouldSearchOnBlur({ ...base, query: 'Sarah Lee at Acme', lastQuery: 'Sarah Lee' }),
    ).toBe(true);
  });
});

describe('profile badges', () => {
  it('uses plain words', () => {
    expect(profileBadge(true, 'exact_match')).toBe('Best match');
    expect(profileBadge(false, 'exact_match')).toBe('Same name, check it');
    expect(profileBadge(false, 'ambiguous')).toBe('Maybe');
    expect(profileBadge(false, 'namesake')).toBe('Different company');
    expect(profileBadge(false, 'colleague')).toBeUndefined();
  });
});

describe('profileSearchable', () => {
  it('needs a full name, or a first name with the company', () => {
    expect(profileSearchable('Sarah Lee', '')).toBe(true);
    expect(profileSearchable('Sarah', 'Acme')).toBe(true);
    expect(profileSearchable('Sarah', '')).toBe(false);
    expect(profileSearchable('S', 'Acme')).toBe(false);
    expect(profileSearchable('Sarah', 'A')).toBe(false);
  });
});

describe('daily limit', () => {
  it('is its own failure, with a plain sentence', () => {
    const caught = Object.assign(
      new Error('Daily limit reached for searches. It resets at midnight UTC.'),
      {
        status: 429,
      },
    );
    expect(classifyFailure(caught)).toBe('daily_limit');
    expect(failureText('daily_limit')).toContain('midnight UTC');
  });
});

describe('answers that arrive after the rep has filled the field', () => {
  it('drops them only when the field was empty at the start and is filled now', () => {
    expect(resultsStillWanted(false, true)).toBe(false);
    expect(resultsStillWanted(false, false)).toBe(true);
    // A deliberate "search again" on a filled field still shows its answer.
    expect(resultsStillWanted(true, true)).toBe(true);
  });
});

describe('lookup timeouts', () => {
  it('gives LinkedIn longer than its slowest server-side search (about 24 s)', () => {
    expect(LINKEDIN_LOOKUP_TIMEOUT_MS).toBe(40_000);
    expect(LINKEDIN_LOOKUP_TIMEOUT_MS).toBeGreaterThan(24_000);
    expect(LOOKUP_TIMEOUT_MS).toBe(10_000);
  });
});

it('keeps network failure separate from a server outage and a network timeout', () => {
  expect(failureText(classifyFailure(new NetworkError(false)))).toBe(
    'No signal. Your details are kept.',
  );
  expect(classifyFailure(new NetworkError(true))).toBe('timeout');
  expect(classifyFailure(new Error('offline'), false)).toBe('offline');
});
