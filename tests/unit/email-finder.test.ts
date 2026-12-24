import { afterEach, describe, expect, it, vi } from 'vitest';
import { callFixedApi, FixedApiError } from '@/lib/http/fixed-api';
import { companyDomain, matchedEmail } from '@/lib/enrich/email/match';
import { createEmailFinderHandler, findWithAnymail } from '@/lib/enrich/email/finder';
import type { JobContext } from '@/lib/jobs/types';
import { productionEmailFinder } from '@/lib/enrich/email/store';

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => db }));

vi.mock('@/lib/http/fixed-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/http/fixed-api')>()),
  callFixedApi: vi.fn(),
}));
afterEach(() => vi.clearAllMocks());

describe('work email provider', () => {
  it.each([
    ['valid', 'sarah.lee@acme.test', 'sarah.lee@acme.test'],
    ['valid', 'slee@acme.test', 'slee@acme.test'],
    ['valid', 'sarah.lee@other.test', null],
    ['valid', 'sarah.lee@acme.test.other.test', null],
    ['valid', 'info@acme.test', null],
    ['valid', 'sarah.jones@acme.test', null],
    ['valid', 'sarah@acme.test', null],
    ['valid', 'sarah+lee@acme.test', null],
    ['risky', 'sarah.lee@acme.test', null],
    ['not_found', 'sarah.lee@acme.test', null],
  ])('validates %s / %s', async (email_status, email, expected) => {
    vi.mocked(callFixedApi).mockResolvedValue({ email_status, email });
    expect(await findWithAnymail('dummy', 'Sarah Lee', 'acme.test')).toBe(expected);
    expect(callFixedApi).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.anymailfinder.com/v5.1/find-email/person',
        headers: { Authorization: 'dummy' },
        body: { full_name: 'Sarah Lee', domain: 'acme.test' },
        redirect: 'error',
      }),
    );
  });

  it('uses a company host from the saved site', () => {
    expect(companyDomain('https://www.acme.test/about')).toBe('acme.test');
    expect(companyDomain('https://www.linkedin.com/company/acme')).toBeNull();
    expect(companyDomain('https://acme.test@other.test')).toBeNull();
    expect(companyDomain('https://co.uk')).toBeNull();
  });
});

function fixture() {
  const context: JobContext = {
    job: { attempts: 1, max_attempts: 3 } as JobContext['job'],
    defer: vi.fn(() => {
      throw new Error('Deferred');
    }),
    step: async (_name, _ms, run) => run(),
  };
  const deps = {
    load: vi.fn().mockResolvedValue({ name: 'sarah lee', domain: 'acme.test' }),
    cached: vi.fn().mockResolvedValue(null),
    reserve: vi.fn().mockResolvedValue('Sarah Lee'),
    find: vi.fn().mockResolvedValue('sarah.lee@acme.test'),
    finish: vi.fn().mockResolvedValue(undefined),
  };
  return { deps, context, run: createEmailFinderHandler(deps) };
}

it('never calls a provider for an absent or ineligible confirmation or a capped rep', async () => {
  const { deps, context, run } = fixture();
  deps.load.mockResolvedValueOnce(null);
  deps.reserve.mockResolvedValueOnce(null).mockResolvedValueOnce('');
  await run(context);
  await run(context);
  await expect(run(context)).rejects.toThrow('Deferred');
  expect(deps.find).not.toHaveBeenCalled();
  expect(deps.finish).not.toHaveBeenCalled();
});

it('reuses a recent result without charging or advancing its age', async () => {
  const { deps, context, run } = fixture();
  const result = { email: 'sarah.lee@acme.test', checkedAt: '2026-12-20T00:00:00Z' };
  deps.cached.mockResolvedValue(result);
  await run(context);
  expect(deps.finish).toHaveBeenCalledWith(result);
  expect(deps.reserve).not.toHaveBeenCalled();
  expect(deps.find).not.toHaveBeenCalled();
});

it('retries a timeout through the queue and rechecks eligibility before calling again', async () => {
  const { deps, context, run } = fixture();
  deps.find.mockRejectedValueOnce(new FixedApiError('timeout', 'test timeout'));
  await expect(run(context)).rejects.toThrow('Finder timeout');
  expect(deps.finish).not.toHaveBeenCalled();
  deps.reserve.mockResolvedValueOnce(null);
  await run({ ...context, job: { ...context.job, attempts: 2 } });
  expect(deps.reserve).toHaveBeenCalledTimes(2);
  expect(deps.find).toHaveBeenCalledTimes(1);
});

it('reports a final timeout without writing a false miss', async () => {
  const { deps, context, run } = fixture();
  deps.find.mockRejectedValueOnce(new FixedApiError('timeout', 'test timeout'));
  await expect(run({ ...context, job: { ...context.job, attempts: 3 } })).rejects.toThrow(
    'Finder timeout',
  );
  expect(deps.finish).not.toHaveBeenCalled();
});

it.each([
  'hotmail.co.uk',
  'yahoo.co.uk',
  'live.com',
  'me.com',
  'aol.com',
  'protonmail.com',
  'pm.me',
  'zoho.com',
  'gmx.com',
  'shop.myshopify.com',
  'landing.webflow.io',
  'shop.squarespace.com',
  'space.notion.site',
  'mailinator.com',
])('rejects the shared domain %s in both website and provider results', (host) => {
  expect(companyDomain('https://' + host)).toBeNull();
  expect(matchedEmail('sarah.lee@' + host, 'Sarah Lee', host)).toBeNull();
});

it.each([400, 401, 402, 403])(
  'defers HTTP %s failures without caching a result',
  async (status) => {
    const { deps, context, run } = fixture();
    deps.find.mockRejectedValueOnce(new FixedApiError('status', 'made-up fault', status));
    await expect(run(context)).rejects.toThrow('Deferred');
    expect(context.defer).toHaveBeenCalledWith(expect.any(Number));
    expect(deps.finish).not.toHaveBeenCalled();
  },
);

it('rejects an unrecognized provider status instead of caching a miss', async () => {
  vi.mocked(callFixedApi).mockResolvedValue({ email_status: 'provider_error' });
  await expect(findWithAnymail('dummy', 'Sarah Lee', 'acme.test')).rejects.toThrow();
});

it('checks suppression before consulting the address cache or reserving a call', async () => {
  const { context } = fixture();
  const job = { ...context.job, session_id: 'lead', user_id: 'rep', id: 'job' };
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({
      data: { name_key: 'sarah lee', domain: 'acme.test' },
      error: null,
    }),
  };
  db.from.mockReturnValue(query);
  db.rpc.mockResolvedValue({ data: true, error: null });
  await productionEmailFinder(job, 'dummy')({ ...context, job });
  expect(db.rpc).toHaveBeenCalledExactlyOnceWith('email_finder_suppressed', {
    p_user_id: 'rep',
    p_name_key: 'sarah lee',
    p_domain: 'acme.test',
  });
  expect(db.from).toHaveBeenCalledExactlyOnceWith('lead_email_finder');
  expect(callFixedApi).not.toHaveBeenCalled();
});
