import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  dbError: null as unknown,
  oldest: null as string | null,
  queries: 0,
  dead: 0,
  alert: vi.fn(),
  types: null as string[] | null,
  orFilter: null as string | null,
  deadIds: [] as string[],
  claim: vi.fn(),
  ping: vi.fn(),
  searchRows: vi.fn(),
  vendor: vi.fn(),
}));
vi.mock('@/lib/security/once', () => ({
  claimOnce: state.claim,
  pingRedis: state.ping,
  withRedis: state.searchRows,
}));
vi.mock('@/lib/http/fixed-api', () => ({ callFixedApi: state.vendor }));

vi.mock('@/lib/alert', () => ({ alert: state.alert }));
const searchEnv = vi.hoisted(() => ({ SEARCH_PROVIDER: undefined as 'serper' | undefined }));
vi.mock('@/lib/env', () => ({
  env: {
    CHAT_ENABLED: true,
    MODEL_CHAT: 'some/model',
    get SEARCH_PROVIDER() {
      return searchEnv.SEARCH_PROVIDER;
    },
    SEARCH_API_KEY: 'fictional-key',
    SEARCH_FALLBACK_PROVIDER: 'serpapi',
    SEARCH_FALLBACK_API_KEY: undefined,
  },
}));
const handlerState = vi.hoisted(() => ({
  handlers: { enrich: () => {}, followup: () => {} } as Record<string, () => void>,
}));
vi.mock('@/lib/jobs/handlers', () => ({
  get handlers() {
    return handlerState.handlers;
  },
}));

vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: (table: string) => {
      const result = () => {
        state.queries += 1;
        return table === 'jobs' && !state.dbError
          ? { data: state.oldest ? [{ run_after: state.oldest }] : [], error: null }
          : { data: null, error: state.dbError ?? { message: `unexpected table ${table}` } };
      };
      const chain: Record<string, unknown> = {};
      let head = false;
      chain.select = (_columns: string, options?: { head?: boolean }) => {
        head = Boolean(options?.head);
        return chain;
      };
      chain.eq = () => chain;
      chain.or = (filter: string) => {
        state.orFilter = filter;
        return chain;
      };
      chain.gte = () => {
        state.queries += 1;
        return Promise.resolve(
          state.dbError
            ? { count: null, error: state.dbError }
            : {
                count: state.dead,
                data: (state.deadIds.length
                  ? state.deadIds
                  : Array.from({ length: state.dead }, (_, i) => `job-${i}`)
                ).map((id) => ({ id })),
                error: null,
              },
        );
      };
      chain.in = (_column: string, values: string[]) => {
        state.types = values;
        return chain;
      };
      chain.order = () => chain;
      chain.limit = () => {
        void head;
        return Promise.resolve(result());
      };
      return chain;
    },
  }),
}));

import { GET } from '@/app/api/health/route';

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

describe('GET /api/health (T-020)', () => {
  beforeEach(() => {
    // Step past the 5-second shared answer so each test sees fresh state.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.now() + 60_000));
    state.dbError = null;
    state.oldest = null;
    state.queries = 0;
    state.dead = 0;
    state.alert.mockReset();
    state.deadIds = [];
    state.claim.mockReset().mockResolvedValue(true);
    state.ping.mockReset().mockResolvedValue({ status: 'ok' });
    state.searchRows.mockReset();
    state.vendor.mockReset();
    searchEnv.SEARCH_PROVIDER = undefined;
  });

  it.each(['unknown', 'ok', 'down'] as const)(
    'reports stored search %s without vendor calls',
    async (status) => {
      searchEnv.SEARCH_PROVIDER = 'serper';
      state.searchRows.mockResolvedValue(
        status === 'unknown'
          ? [null]
          : status === 'ok'
            ? [{ lastSuccess: Date.now() }]
            : [{ lastFailure: Date.now(), reason: 'http_401' }],
      );
      const response = await GET();
      const body = await response.json();
      expect(response.status).toBe(200);
      expect(body.status).toBe(status === 'down' ? 'degraded' : 'ok');
      expect(body.checks.search).toBe(status);
      if (status === 'down') expect(body.reasons).toContain('serper: http_401');
      expect(state.vendor).not.toHaveBeenCalled();
    },
  );

  it('leaves out jobs cancelled on purpose, but keeps a null last_error', async () => {
    state.dead = 0;
    state.orFilter = null;
    await GET();
    expect(state.orFilter).toBe(
      'last_error.is.null,last_error.not.in.(removal_requested,session_voided,card_released,daily_budget,no_conversation)',
    );
  });

  it('is ok with a fresh queue', async () => {
    state.oldest = minutesAgo(2);
    const response = await GET();
    expect(response.status).toBe(200);
    expect((await response.json()).checks.queue).toBe('ok');
  });

  it('only counts job types that have a handler', async () => {
    await GET();
    expect(state.types).toEqual(['enrich', 'followup']);
  });

  it('is 503 with a reason when the oldest queued job is over 10 minutes old', async () => {
    state.oldest = minutesAgo(25);
    const response = await GET();
    const body = await response.json();
    expect(response.status).toBe(503);
    expect(body.checks.queue).toBe('stale');
    expect(body.reason).toMatch(/oldest queued job is 25 minutes old/);
  });

  it('alerts when the queue is stalled', async () => {
    state.oldest = minutesAgo(30);
    await GET();
    expect(state.alert).toHaveBeenCalledWith(
      'queue_stalled',
      expect.objectContaining({ source: 'health' }),
    );
  });

  it('is degraded but still 200 when jobs went dead recently, and alerts once per new job', async () => {
    state.dead = 2;
    state.claim.mockImplementation(async (key: string) => key.endsWith('job-0'));
    const response = await GET();
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.checks.deadJobs).toBe('degraded');
    expect(body.reasons).toEqual(['2 job(s) went dead in the last 24 hours']);
    expect(state.alert).toHaveBeenCalledWith('job_dead', {
      source: 'health',
      deadJobs: 2,
      newDeadJobIds: ['job-0'],
    });
  });

  it('does not alert again for dead jobs it has already alerted on', async () => {
    state.dead = 1;
    state.claim.mockResolvedValue(false);
    expect((await GET()).status).toBe(200);
    expect(state.alert).not.toHaveBeenCalled();
  });

  it('pings Redis: ok when it answers, degraded (still 200) and alerted when it does not', async () => {
    expect((await (await GET()).json()).checks.redis).toBe('ok');
    vi.setSystemTime(new Date(Date.now() + 60_000));
    state.ping.mockResolvedValue({ status: 'down', reason: 'timeout' });
    const response = await GET();
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.checks.redis).toBe('degraded');
    expect(state.ping).toHaveBeenLastCalledWith(1000);
    expect(state.alert).toHaveBeenCalledWith(
      'redis_degraded',
      expect.objectContaining({ limit: 'health_ping' }),
    );
  });

  it('lists every reason at once', async () => {
    state.oldest = minutesAgo(25);
    state.dead = 1;
    const body = await (await GET()).json();
    expect(body.reasons).toHaveLength(2);
    expect(body.status).toBe('unhealthy');
  });

  it('is 503 with a reason when the database is unreachable', async () => {
    state.dbError = { message: 'down' };
    const response = await GET();
    const body = await response.json();
    expect(response.status).toBe(503);
    expect(body.reason).toBe('database unreachable');
  });

  it('answers repeat callers from a 5-second cache with one query', async () => {
    await GET();
    await GET();
    // The queue query and the dead-jobs count, once for both callers.
    expect(state.queries).toBe(2);
  });

  it('reports enrichment ok when the enrich handler is registered', async () => {
    const body = await (await GET()).json();
    expect(body.checks.enrichment).toBe('ok');
  });

  it('reports enrichment degraded (still 200) when pitches are switched off', async () => {
    handlerState.handlers = { followup: () => {} };
    try {
      const response = await GET();
      expect(response.status).toBe(200);
      expect((await response.json()).checks.enrichment).toBe('degraded');
    } finally {
      handlerState.handlers = { enrich: () => {}, followup: () => {} };
    }
  });
});
