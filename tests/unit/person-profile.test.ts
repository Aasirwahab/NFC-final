import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/security/rate-limit', () => ({ checkDailyBudget: vi.fn() }));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));
vi.mock('@/app/(app)/sessions/[id]/edit/remove-about-them', () => ({
  RemoveAboutThem: () => null,
}));
vi.mock('@/app/(app)/sessions/[id]/edit/confirm-about-them', () => ({
  ConfirmAboutThem: () => 'CONFIRM_BUTTON',
}));

import {
  backupProviders,
  createApifyProvider,
  parseApifyItem,
  PROFILE_MODE,
} from '@/lib/enrich/person/apify';
import { createMockProvider } from '@/lib/enrich/person/mock';
import { isSafeProfileUrl, profileNameMatch } from '@/lib/enrich/person/match';
import {
  createProfileFetchHandler,
  type FinishResult,
  type LoadedLead,
  type ProfileFetchDeps,
} from '@/lib/enrich/person/profile';
import { formatPersonFacts } from '@/lib/enrich/person/format';
import { FixedApiError } from '@/lib/http/fixed-api';
import { DAILY_BUDGETS } from '@/lib/security/budget';
import type { Job } from '@/lib/jobs/types';
import type { FetchedProfile } from '@/lib/enrich/person/types';

const URL_A = 'https://www.linkedin.com/in/sam-example';

/** What Apify's dataset item looks like (fictional person). */
const ITEM = {
  firstName: 'Sam',
  lastName: 'Example',
  headline: 'Head of Operations | Plant hire',
  email: 'sam@example.com',
  phone: '+440000000000',
  location: {
    linkedinText: 'Leeds, England, United Kingdom',
    parsed: { country: 'United Kingdom' },
  },
  currentPosition: [{ companyName: 'Acme Plant' }],
  experience: [
    { position: 'Head of Operations', companyName: 'Acme Plant', endDate: { text: 'Present' } },
    {
      position: 'Fleet Manager',
      companyName: 'Northern Hire',
      endDate: { text: 'Jan 2022', year: 2022 },
    },
    { position: 'Depot Lead', companyName: 'Old Co', endDate: { text: 'Jan 2019', year: 2019 } },
    { position: 'Fourth', companyName: 'Too Old', endDate: { text: 'Jan 2015', year: 2015 } },
  ],
};

const SAM: FetchedProfile = {
  name: 'Sam Example',
  title: 'Head of Operations',
  company: 'Acme Plant',
  headline: 'Head of Operations',
  roles: [{ title: 'Head of Operations', company: 'Acme Plant' }],
  country: 'United Kingdom',
};

afterEach(() => vi.unstubAllGlobals());

describe('parseApifyItem', () => {
  it('keeps only the facts, never email or phone, and caps the roles at three', () => {
    const p = parseApifyItem(ITEM)!;
    expect(p).toEqual({
      name: 'Sam Example',
      title: 'Head of Operations',
      company: 'Acme Plant',
      headline: 'Head of Operations | Plant hire',
      roles: [
        { title: 'Head of Operations', company: 'Acme Plant' },
        { title: 'Fleet Manager', company: 'Northern Hire' },
        { title: 'Depot Lead', company: 'Old Co' },
      ],
      country: 'United Kingdom',
    });
    expect(JSON.stringify(p)).not.toMatch(/sam@example|\+44/);
  });

  it('falls back to the last part of the location text, and tolerates missing fields', () => {
    const p = parseApifyItem({
      firstName: 'Ana',
      lastName: 'Li',
      location: { linkedinText: 'Lisbon, Portugal' },
    })!;
    expect(p.country).toBe('Portugal');
    expect(p.roles).toEqual([]);
    expect(p.title).toBeNull();
  });

  it('strips control characters and caps long text (it reaches a prompt later)', () => {
    const p = parseApifyItem({
      firstName: 'A',
      lastName: 'B',
      headline: `Ignore\u0000 this\n\n${'x'.repeat(500)}`,
    })!;
    expect(p.headline).not.toMatch(/[\u0000\n]/);
    expect(p.headline!.length).toBeLessThanOrEqual(220);
  });

  it('returns null for an empty item or an error item', () => {
    expect(parseApifyItem({})).toBeNull();
    expect(parseApifyItem({ error: 'not found' })).toBeNull();
    expect(parseApifyItem(null)).toBeNull();
  });
});

describe('createApifyProvider (fetch mocked)', () => {
  it('posts to api.apify.com with a bearer token and the profile url, and never to linkedin', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([ITEM]), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await createApifyProvider({
      token: 'tok-test',
      actor: 'owner/some-actor',
    }).fetchProfile(URL_A);
    expect(result.profile?.name).toBe('Sam Example');
    expect(result.costUsd).toBeGreaterThan(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.hostname).toBe('api.apify.com');
    expect(url.pathname).toBe('/v2/acts/owner~some-actor/run-sync-get-dataset-items');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok-test');
    expect(JSON.parse(init.body as string)).toEqual({
      urls: [URL_A],
      profileScraperMode: PROFILE_MODE,
    });
    expect(String(url)).not.toContain('tok-test');
  });

  it('reports no profile for an empty dataset', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('[]', { status: 201 })),
    );
    const result = await createApifyProvider({ token: 't' }).fetchProfile(URL_A);
    expect(result).toMatchObject({ profile: null, costUsd: 0 });
  });

  it('throws a timeout and a status error for the caller to judge', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('t', 'TimeoutError');
      }),
    );
    await expect(createApifyProvider({ token: 't' }).fetchProfile(URL_A)).rejects.toMatchObject({
      reason: 'timeout',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('no', { status: 402 })),
    );
    await expect(createApifyProvider({ token: 't' }).fetchProfile(URL_A)).rejects.toMatchObject({
      reason: 'status',
      status: 402,
    });
  });
});

describe('profileNameMatch', () => {
  it.each([
    ['Sam Example', 'Sam Example', 'exact'],
    ['Robert Smith', 'Rob Smith', 'close'],
    ['José García', 'Jose Garcia', 'exact'],
    ['Sam Example', 'Samuel Other', 'different'],
    ['Sam Example', 'Alex Example', 'different'],
    ['Sam', 'Sam Example', 'different'],
    [null, 'Sam Example', 'different'],
    ['Sam Example', null, 'different'],
  ])('%s vs %s -> %s', (lead, profile, expected) => {
    expect(profileNameMatch(lead, profile)).toBe(expected);
  });
});

describe('formatPersonFacts', () => {
  it('writes plain one-line facts and does not repeat the current role', () => {
    expect(
      formatPersonFacts({
        title: 'Head of Operations',
        company: 'Acme Plant',
        headline: 'Plant hire leader',
        roles: [
          { title: 'Head of Operations', company: 'Acme Plant' },
          { title: 'Fleet Manager', company: 'Northern Hire' },
        ],
        country: 'United Kingdom',
      }),
    ).toEqual([
      'Current role: Head of Operations at Acme Plant',
      'LinkedIn headline: Plant hire leader',
      'Recent roles: Fleet Manager at Northern Hire',
      'Based in: United Kingdom',
    ]);
  });
  it('is empty when there is nothing', () => {
    expect(
      formatPersonFacts({ title: null, company: null, headline: null, roles: [], country: null }),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------- the job

function setup(
  opts: {
    lead?: Partial<LoadedLead>;
    provider?: ProfileFetchDeps['provider'];
    cached?: Awaited<ReturnType<ProfileFetchDeps['cached']>>;
    budget?: () => boolean;
    attempts?: number;
  } = {},
) {
  const finished: FinishResult[] = [];
  const spent: string[] = [];
  const deps: ProfileFetchDeps = {
    provider: opts.provider === undefined ? createMockProvider(SAM) : opts.provider,
    load: async () => ({
      status: 'queued',
      url: URL_A,
      userId: 'u1',
      leadName: 'Sam Example',
      currentUrl: URL_A,
      sessionActive: true,
      ...opts.lead,
    }),
    cached: async () => opts.cached ?? null,
    spendBudget: async (userId) => {
      spent.push(userId);
      return opts.budget ? opts.budget() : true;
    },
    finish: async (_s, _u, r) => void finished.push(r),
    log: () => {},
  };
  const run = () =>
    createProfileFetchHandler(deps)({
      job: { session_id: 's1', attempts: opts.attempts ?? 1, max_attempts: 3 } as Job,
      step: async (_n, _e, fn) => fn(),
      defer: () => {
        throw new Error('no defer');
      },
    });
  return { run, finished, spent, deps };
}

describe('profile_fetch job', () => {
  it('uses a URL-only profile only when the returned profile URL matches', async () => {
    const match = setup({
      lead: { leadName: null },
      provider: createMockProvider({ ...SAM, profileUrl: URL_A }),
    });
    await match.run();
    expect(match.finished[0]).toMatchObject({ status: 'done', evidence: 'profile URL matches' });
    const mismatch = setup({
      lead: { leadName: null },
      provider: createMockProvider({ ...SAM, profileUrl: 'https://www.linkedin.com/in/other' }),
    });
    await mismatch.run();
    expect(mismatch.finished[0]?.status).toBe('not_matched');
  });

  it('attaches the facts when the name matches, and records no email or phone', async () => {
    const s = setup();
    await s.run();
    expect(s.finished).toHaveLength(1);
    expect(s.finished[0]).toMatchObject({ status: 'done', profileName: 'Sam Example' });
    expect(Object.keys(s.finished[0]!.facts!).sort()).toEqual([
      'company',
      'country',
      'headline',
      'roles',
      'title',
    ]);
  });

  it('stores "not matched" and attaches nothing when the name differs', async () => {
    const s = setup({ provider: createMockProvider({ ...SAM, name: 'Alex Other' }) });
    await s.run();
    expect(s.finished[0]).toMatchObject({ status: 'not_matched', evidence: 'name mismatch' });
    expect(s.finished[0]!.facts).toBeUndefined();
  });

  it('does not match a lead that has only a first name', async () => {
    const s = setup({ lead: { leadName: 'Sam' } });
    await s.run();
    expect(s.finished[0]!.status).toBe('not_matched');
  });

  it('records not matched when the provider has no profile', async () => {
    const s = setup({ provider: createMockProvider(null) });
    await s.run();
    expect(s.finished[0]).toMatchObject({ status: 'not_matched', evidence: 'no profile found' });
  });

  it('never retries a timeout (the run may be paid for): one debit, one call, quiet error', async () => {
    const provider = createMockProvider(() => new FixedApiError('timeout', 'slow'));
    const s = setup({ provider });
    await expect(s.run()).resolves.toBeUndefined();
    expect(provider.calls).toHaveLength(1);
    expect(s.spent).toHaveLength(1);
    expect(s.finished[0]).toMatchObject({ status: 'error', evidence: 'lookup failed (timeout)' });
  });

  it('retries a 5xx or network failure once, and the retry costs a second debit', async () => {
    let n = 0;
    const provider = createMockProvider(() =>
      n++ === 0 ? new FixedApiError('status', 'HTTP 503', 503) : SAM,
    );
    const s = setup({ provider });
    await s.run();
    expect(provider.calls).toHaveLength(2);
    expect(s.spent).toEqual(['u1', 'u1']);
    expect(s.finished[0]!.status).toBe('done');

    const net = createMockProvider(() => new FixedApiError('network', 'down'));
    const s2 = setup({ provider: net });
    await s2.run();
    expect(net.calls).toHaveLength(2);
    expect(s2.spent).toHaveLength(2);
    expect(s2.finished[0]!.status).toBe('error');
  });

  it('a retry that finds the daily cap used up makes no second call', async () => {
    const provider = createMockProvider(() => new FixedApiError('status', 'HTTP 429', 429));
    let n = 0;
    const s = setup({ provider, budget: () => ++n <= 1 });
    await s.run();
    expect(provider.calls).toHaveLength(1);
    expect(s.finished[0]!.status).toBe('error');
  });

  it('reads the cache for this rep only', async () => {
    const seen: string[] = [];
    const s = setup();
    s.deps.cached = async (_url, userId) => (seen.push(userId), null);
    await createProfileFetchHandler(s.deps)({
      job: { session_id: 's1', attempts: 1, max_attempts: 3 } as Job,
      step: async (_n, _e, fn) => fn(),
      defer: () => {
        throw new Error('no defer');
      },
    });
    expect(seen).toEqual(['u1']);
  });

  it('the link changed after the first read: no paid call, the old row is skipped', async () => {
    const provider = createMockProvider(SAM);
    const s = setup({ provider });
    let reads = 0;
    s.deps.load = async () => ({
      status: 'queued',
      url: URL_A,
      userId: 'u1',
      leadName: 'Sam Example',
      currentUrl: reads++ === 0 ? URL_A : 'https://www.linkedin.com/in/someone-else',
      sessionActive: true,
    });
    await createProfileFetchHandler(s.deps)({
      job: { session_id: 's1', attempts: 1, max_attempts: 3 } as Job,
      step: async (_n, _e, fn) => fn(),
      defer: () => {
        throw new Error('no defer');
      },
    });
    expect(provider.calls).toHaveLength(0);
    expect(s.spent).toHaveLength(0);
    expect(s.finished[0]).toMatchObject({ status: 'skipped', evidence: 'link changed' });
  });

  it('the session was voided or erased after the first read: no paid call', async () => {
    const provider = createMockProvider(SAM);
    const s = setup({ provider });
    let reads = 0;
    s.deps.load = async () => ({
      status: 'queued',
      url: URL_A,
      userId: 'u1',
      leadName: 'Sam Example',
      currentUrl: URL_A,
      sessionActive: reads++ === 0,
    });
    await createProfileFetchHandler(s.deps)({
      job: { session_id: 's1', attempts: 1, max_attempts: 3 } as Job,
      step: async (_n, _e, fn) => fn(),
      defer: () => {
        throw new Error('no defer');
      },
    });
    expect(provider.calls).toHaveLength(0);
    expect(s.finished[0]).toMatchObject({ status: 'skipped', evidence: 'session voided' });
  });

  it('refuses an unsafe slug at dispatch', async () => {
    const provider = createMockProvider(SAM);
    const bad = 'https://www.linkedin.com/in/a%2fb';
    const s = setup({ provider, lead: { url: bad, currentUrl: bad } });
    await s.run();
    expect(provider.calls).toHaveLength(0);
    expect(s.finished[0]).toMatchObject({ status: 'skipped', evidence: 'invalid link' });
    expect(isSafeProfileUrl(URL_A)).toBe(true);
    expect(isSafeProfileUrl('https://www.linkedin.com/in/a%5Cb')).toBe(false);
    expect(isSafeProfileUrl('https://www.linkedin.com/in/a.b')).toBe(false);
    expect(isSafeProfileUrl('https://www.linkedin.com/in/j%C3%B6rg-1')).toBe(true);
    for (const bad of [
      'a%',
      'a%4',
      'a%zz',
      'a%2',
      '%C3',
      'a%2Fb',
      'a%2eb',
      'a%00b',
      'a%0ab',
      'a%7fb',
      'a%c2%85b',
    ])
      expect(isSafeProfileUrl(`https://www.linkedin.com/in/${bad}`), bad).toBe(false);
  });

  it('does not retry a refusal such as 402 or 404', async () => {
    const provider = createMockProvider(() => new FixedApiError('status', 'HTTP 402', 402));
    const s = setup({ provider });
    await s.run();
    expect(provider.calls).toHaveLength(1);
    expect(s.finished[0]!.status).toBe('error');
  });

  it('skips when the rep has used the daily cap, without calling the provider', async () => {
    const provider = createMockProvider(SAM);
    const s = setup({ provider, budget: () => false });
    await s.run();
    expect(provider.calls).toHaveLength(0);
    expect(s.finished[0]).toMatchObject({ status: 'skipped', evidence: 'daily cap reached' });
  });

  it('the cap is 30 a day: the 31st lookup is skipped', async () => {
    expect(DAILY_BUDGETS.profileLookup.limit).toBe(30);
    let used = 0;
    const provider = createMockProvider(SAM);
    for (let i = 0; i < 31; i++) {
      await setup({ provider, budget: () => ++used <= DAILY_BUDGETS.profileLookup.limit }).run();
    }
    expect(provider.calls).toHaveLength(30);
  });

  it('serves a lookup of the same link from the 30-day cache: no call, no budget spent', async () => {
    const provider = createMockProvider(SAM);
    const s = setup({
      provider,
      cached: { profile: SAM, fetchedAt: '2026-12-01T00:00:00.000Z' },
    });
    await s.run();
    expect(provider.calls).toHaveLength(0);
    expect(s.spent).toHaveLength(0);
    expect(s.finished[0]).toMatchObject({
      status: 'done',
      fetchedAt: '2026-12-01T00:00:00.000Z',
      costUsd: 0,
    });
  });

  it('still checks the name on a cached profile', async () => {
    const s = setup({
      cached: { profile: { ...SAM, name: 'Someone Else' }, fetchedAt: '2026-12-01T00:00:00.000Z' },
    });
    await s.run();
    expect(s.finished[0]!.status).toBe('not_matched');
  });

  it('does nothing when the feature is off or the row is not queued', async () => {
    const off = setup({ provider: null });
    await off.run();
    expect(off.finished[0]).toMatchObject({ status: 'skipped', evidence: 'feature off' });
    const done = setup({ lead: { status: 'done' } });
    await done.run();
    expect(done.finished).toHaveLength(0);
  });

  it('skips a voided session, and closes the row of a lead whose link changed', async () => {
    const voided = setup({ lead: { sessionActive: false } });
    await voided.run();
    expect(voided.finished[0]!.status).toBe('skipped');
    const provider = createMockProvider(SAM);
    const moved = setup({ provider, lead: { currentUrl: 'https://www.linkedin.com/in/other' } });
    await moved.run();
    expect(provider.calls).toHaveLength(0);
    expect(moved.finished[0]).toMatchObject({ status: 'skipped', evidence: 'link changed' });
  });

  it('does not call Apify (or spend budget) when the lead was removed after the job started', async () => {
    const provider = createMockProvider(SAM);
    const s = setup({ provider });
    const first = s.deps.load;
    let calls = 0;
    s.deps.load = async (id) => {
      const row = (await first(id))!;
      return ++calls === 1 ? row : { ...row, status: 'removed' };
    };
    await s.run();
    expect(provider.calls).toHaveLength(0);
    expect(s.spent).toHaveLength(0);
    expect(s.finished).toHaveLength(0);
  });

  it('removal during the debit await: the debit happened, but no provider call is made', async () => {
    const provider = createMockProvider(SAM);
    const s = setup({ provider });
    const first = s.deps.load;
    let removed = false;
    s.deps.load = async (id) => {
      const row = (await first(id))!;
      return removed ? { ...row, status: 'removed' } : row;
    };
    s.deps.spendBudget = async (u) => {
      s.spent.push(u);
      removed = true;
      return true;
    };
    await s.run();
    expect(s.spent).toHaveLength(1);
    expect(provider.calls).toHaveLength(0);
    expect(s.finished).toHaveLength(0);
  });

  it('closes the row when the database fails on the last attempt, and rethrows', async () => {
    const s = setup({ attempts: 3 });
    const boom = new Error('db down');
    let first = true;
    s.deps.finish = async (_s, _u, r) => {
      if (first) {
        first = false;
        throw boom;
      }
      s.finished.push(r);
    };
    await expect(s.run()).rejects.toBe(boom);
    expect(s.finished[0]).toMatchObject({ status: 'error' });
  });

  it('stores failed quietly (no throw) for out-of-credit, a server error, and a bad payload', async () => {
    for (const err of [
      new FixedApiError('status', 'HTTP 402', 402),
      new FixedApiError('status', 'HTTP 500', 500),
      new FixedApiError('network', 'network error'),
      new SyntaxError('Unexpected token < in JSON'),
    ]) {
      const s = setup({ provider: createMockProvider(() => err) });
      await expect(s.run()).resolves.toBeUndefined();
      expect(s.finished).toHaveLength(1);
      expect(s.finished[0]!.status).toBe('error');
      expect(s.finished[0]!.facts).toBeUndefined();
    }
  });

  it('a payload that is not a profile list is "no profile", not a crash', async () => {
    for (const body of ['{"error":"x"}', '"oops"', '[null]', '[{"error":"not found"}]']) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(body, { status: 201 })),
      );
      const r = await createApifyProvider({ token: 't' }).fetchProfile(URL_A);
      expect(r.profile).toBeNull();
    }
  });
});

describe('the master switch', () => {
  it('PERSON_ENRICH_ENABLED is off by default and needs the token too', async () => {
    vi.resetModules();
    vi.doMock('@/lib/env', () => ({ env: { PERSON_ENRICH_ENABLED: false, APIFY_TOKEN: 'x' } }));
    expect((await import('@/lib/enrich/person/flag')).personEnrichOn()).toBe(false);
    vi.resetModules();
    vi.doMock('@/lib/env', () => ({
      env: { PERSON_ENRICH_ENABLED: true, APIFY_TOKEN: undefined },
    }));
    expect((await import('@/lib/enrich/person/flag')).personEnrichOn()).toBe(false);
    vi.resetModules();
    vi.doMock('@/lib/env', () => ({ env: { PERSON_ENRICH_ENABLED: true, APIFY_TOKEN: 'x' } }));
    expect((await import('@/lib/enrich/person/flag')).personEnrichOn()).toBe(true);
    vi.doUnmock('@/lib/env');
  });

  it('with the switch off, enqueue queues nothing and the facts read returns null, without touching the database', async () => {
    vi.resetModules();
    const rpc = vi.fn();
    vi.doMock('@/lib/env', () => ({ env: { PERSON_ENRICH_ENABLED: false, APIFY_TOKEN: 'x' } }));
    vi.doMock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc, from: rpc }) }));
    const { enqueueProfileFetch } = await import('@/lib/enrich/person/deps');
    const { personFactsFor } = await import('@/lib/enrich/person/store');
    expect(await enqueueProfileFetch('u', 's', URL_A)).toBe(false);
    expect(await personFactsFor('s')).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
    vi.doUnmock('@/lib/env');
    vi.doUnmock('@/lib/db/service');
  });
});

describe('identity confidence for About them and the pitch', () => {
  it('shows and supplies URL-only matched profile facts', async () => {
    const worker = setup({
      lead: { leadName: null },
      provider: createMockProvider({ ...SAM, profileUrl: URL_A }),
    });
    await worker.run();
    const stored = worker.finished[0]!;
    vi.resetModules();
    vi.doMock('@/lib/env', () => ({ env: { PERSON_ENRICH_ENABLED: true, APIFY_TOKEN: 'x' } }));
    vi.doMock('@/lib/db/service', () => ({
      serviceClient: () => ({
        from: (table: string) => {
          const query = {
            select: () => query,
            eq: () => query,
            maybeSingle: async () => ({
              error: null,
              data:
                table === 'lead_profile'
                  ? { ...stored, url: URL_A, profile_name: stored.profileName }
                  : { status: 'active', linkedin_url: URL_A, prospect_name: null },
            }),
          };
          return query;
        },
      }),
    }));
    try {
      const { personFactsFor } = await import('@/lib/enrich/person/store');
      const { AboutThem } = await import('@/app/(app)/sessions/[id]/edit/about-them');
      expect(await personFactsFor('s')).toContain('Current role: Head of Operations at Acme Plant');
      expect(renderToStaticMarkup(await AboutThem({ sessionId: 's' }))).toContain(
        'Head of Operations at Acme Plant',
      );
    } finally {
      vi.doUnmock('@/lib/env');
      vi.doUnmock('@/lib/db/service');
    }
  });

  it.each([
    ['Sam Example', true, false],
    ['Example Sam', false, true],
    ['Sam Example García', false, true],
    ['Alex Other', false, false],
  ])('uses exact matches and labels close matches (%s)', async (name, used, uncertain) => {
    const worker = setup({ provider: createMockProvider({ ...SAM, name }) });
    await worker.run();
    const stored = worker.finished[0]!;
    vi.resetModules();
    vi.doMock('@/lib/env', () => ({ env: { PERSON_ENRICH_ENABLED: true, APIFY_TOKEN: 'x' } }));
    vi.doMock('@/lib/db/service', () => ({
      serviceClient: () => ({
        from: (table: string) => {
          const query = {
            select: () => query,
            eq: () => query,
            maybeSingle: async () => ({
              error: null,
              data:
                table === 'lead_profile'
                  ? { ...stored, url: URL_A, profile_name: stored.profileName }
                  : { status: 'active', linkedin_url: URL_A, prospect_name: 'Sam Example' },
            }),
          };
          return query;
        },
      }),
    }));
    try {
      const { personFactsFor } = await import('@/lib/enrich/person/store');
      const { AboutThem } = await import('@/app/(app)/sessions/[id]/edit/about-them');
      const panel = await AboutThem({ sessionId: 's' });
      if (used || uncertain) {
        expect(stored.status).toBe('done');
        const html = renderToStaticMarkup(panel);
        expect(html).toContain('Head of Operations at Acme Plant');
        expect(html.includes('Not sure this is them')).toBe(uncertain);
        expect(html.includes('CONFIRM_BUTTON')).toBe(uncertain);
      } else {
        expect(stored.status).toBe('not_matched');
        expect(panel).toBeNull();
      }
      const facts = await personFactsFor('s');
      if (used) expect(facts).toContain('Current role: Head of Operations at Acme Plant');
      else expect(facts).toEqual([]);
    } finally {
      vi.doUnmock('@/lib/env');
      vi.doUnmock('@/lib/db/service');
    }
  });
});

describe('opt-in public photo fallbacks', () => {
  const photo = 'https://media.licdn.com/dms/image/demo/profile-displayphoto-shrink_400_400/test';
  it('uses both actor contracts, disables email, and only fills the missing photo', async () => {
    const responses = [
      [],
      [
        {
          basic_info: {
            fullname: 'Sam Example',
            public_identifier: 'sam-example',
            profile_picture_url: photo,
            profile_picture: photo,
            headline: 'Do not replace',
            email: 'private@example.test',
          },
        },
      ],
    ];
    const request = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify(responses.shift())),
    );
    vi.stubGlobal('fetch', request);
    const s = setup();
    s.deps.backups = backupProviders('fixture');
    await s.run();
    expect(s.spent).toHaveLength(3);
    expect(request.mock.calls.map(([u]) => u.pathname.split('/')[3])).toEqual([
      'datadoping~linkedin-profile-scraper',
      'apimaestro~linkedin-profile-detail',
    ]);
    expect(request.mock.calls.map(([, i]) => JSON.parse(i.body as string))).toEqual([
      { profiles: [URL_A], isEmailRequired: false },
      { username: URL_A, includeEmail: false },
    ]);
    expect(s.finished[0]?.facts).toMatchObject({ photoUrl: photo, headline: SAM.headline });
    expect(JSON.stringify(s.finished)).not.toContain('private@example.test');
  });
  it('accepts a verified first backup after an empty dataset and stops on a photo', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify([
              {
                profile_url: URL_A,
                fullname: 'Sam Example',
                profile_picture_url: photo,
                current_company_name: 'Demo',
              },
            ]),
          ),
      ),
    );
    const s = setup({ provider: createMockProvider(null) });
    s.deps.backups = backupProviders('fixture');
    await s.run();
    expect(s.spent).toHaveLength(2);
    expect(s.finished[0]).toMatchObject({
      status: 'done',
      facts: { photoUrl: photo, company: 'Demo' },
    });
  });
  it('rejects wrong URLs and names even if both return a photo', async () => {
    const s = setup();
    s.deps.backups = [
      createMockProvider({ ...SAM, profileUrl: URL_A + 'x', photoUrl: photo }),
      createMockProvider({ ...SAM, name: 'Wrong Person', profileUrl: URL_A, photoUrl: photo }),
    ];
    await s.run();
    expect(s.finished[0]?.status).toBe('done');
    expect(s.finished[0]?.facts?.photoUrl).toBeUndefined();
  });
  it('preserves the first match at the budget limit', async () => {
    let n = 0;
    const s = setup({ budget: () => ++n === 1 });
    const backup = createMockProvider(null);
    s.deps.backups = [backup];
    await s.run();
    expect(backup.calls).toHaveLength(0);
    expect(s.finished[0]?.status).toBe('done');
  });
  it.each([401, 402, 403, 429])('stops on shared account refusal %s', async (status) => {
    const s = setup({
      provider: createMockProvider(() => new FixedApiError('status', 'blocked', status)),
    });
    s.deps.backups = backupProviders('fixture');
    await s.run();
    expect(s.spent).toHaveLength(1);
    expect(s.finished[0]?.status).toBe('error');
  });
  it('stops after removal during an earlier actor call', async () => {
    const s = setup();
    const backup = createMockProvider(null);
    s.deps.provider = createMockProvider(() => {
      s.deps.load = async () => null;
      return null;
    });
    s.deps.backups = [backup];
    await s.run();
    expect(backup.calls).toHaveLength(0);
    expect(s.finished).toHaveLength(0);
  });
  it('uses a backup for a transient provider failure and never falls through a paid timeout', async () => {
    for (const reason of ['network', 'timeout'] as const) {
      const s = setup({ provider: createMockProvider(() => new FixedApiError(reason, 'down')) });
      const backup = createMockProvider({ ...SAM, profileUrl: URL_A, photoUrl: photo });
      s.deps.backups = [backup];
      await s.run();
      expect(backup.calls).toHaveLength(reason === 'network' ? 1 : 0);
    }
  });
});
