import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  email: false,
  lease: vi.fn(),
  held: vi.fn(),
  renew: vi.fn(),
  due: false,
  rpc: vi.fn(),
  alert: vi.fn(),
  set: vi.fn(),
  read: vi.fn(),
  releaseLease: vi.fn(),
  publish: vi.fn(),
  kick: vi.fn(),
  after: vi.fn(),
  runEventSearch: vi.fn(),
}));

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: m.after,
}));
vi.mock('@/lib/search/event', () => ({ runEventSearch: m.runEventSearch }));
vi.mock('@/lib/env', () => ({ env: { CRON_SECRET: 's'.repeat(32), RETENTION_MONTHS: 12 } }));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: () => m.email }));
vi.mock('@/lib/alert', () => ({ alert: m.alert }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc: m.rpc }) }));
vi.mock('@/lib/jobs/kick', () => ({
  kickWorkers: async () => (m.kick(), { staleQueued: 0, claimable: 0, running: 0 }),
}));
vi.mock('@/lib/jobs/store', () => ({ supabaseJobStore: { reap: async () => [] } }));
vi.mock('@/lib/security/once', () => ({
  acquireLease: m.lease,
  isHeld: m.held,
  renewLease: m.renew,
  releaseLease: m.releaseLease,
  setMarker: m.set,
  readMarker: m.read,
  publishIfLeased: m.publish,
}));

import { GET } from '@/app/api/cron/jobs/route';

const call = () =>
  GET(
    new Request('http://t/api/cron/jobs', {
      headers: { authorization: `Bearer ${'s'.repeat(32)}` },
    }),
  );

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  m.rpc.mockImplementation(async (name: string) => ({
    data: name === 'purge_backlog_exists' ? m.due : 0,
    error: null,
  }));
  m.due = false;
  m.held.mockResolvedValue(false);
  m.renew.mockResolvedValue(true);
  m.publish.mockResolvedValue(true);
  m.email = false;
  m.read.mockResolvedValue(null);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('cron retention purge lease', () => {
  it('clears old team invites with the purge, and tells the database the teams switch', async () => {
    m.lease.mockResolvedValue('token');
    await call();
    expect(m.rpc).toHaveBeenCalledWith('team_master', { p_on: false });
    expect(m.rpc.mock.calls.filter(([name]) => name === 'team_purge_invites')).toHaveLength(1);
    m.rpc.mockClear();
    m.held.mockResolvedValue(true);
    await call();
    expect(m.rpc.mock.calls.map(([name]) => name)).not.toContain('team_purge_invites');
  });

  const purges = () => m.rpc.mock.calls.filter(([name]) => name === 'purge_expired_sessions');
  const batches = (sizes: (number | Error | 'error')[]) =>
    m.rpc.mockImplementation(async (name: string) => {
      if (name === 'purge_backlog_exists') return { data: m.due, error: null };
      if (name !== 'purge_expired_sessions') return { data: 0, error: null };
      const next = sizes.shift() ?? 0;
      if (next instanceof Error) throw next;
      if (next === 'error') return { data: null, error: { message: 'lock timeout' } };
      return { data: next, error: null };
    });
  const doneKey = /^retention-purge-done:\d{4}-/;

  it('checks the day marker and cooldown with failClosed, then takes one date-independent lease', async () => {
    m.lease.mockResolvedValue(null);
    const body = await (await call()).json();
    expect(m.held).toHaveBeenCalledWith(expect.stringMatching(doneKey), { failClosed: true });
    expect(m.held).toHaveBeenCalledWith('retention-purge-cooldown', { failClosed: true });
    expect(m.lease).toHaveBeenCalledWith('retention-purge-running', 360);
    expect(m.rpc).not.toHaveBeenCalledWith('purge_expired_sessions', expect.anything());
    expect(body.purged).toBeNull();
  });

  it('takes no lease while the day is done or a cooldown is up', async () => {
    m.held.mockResolvedValue(true);
    await call();
    expect(m.lease).not.toHaveBeenCalled();
    expect(purges()).toHaveLength(0);
  });

  it('purges when it wins the lease', async () => {
    m.lease.mockResolvedValue('tok');
    expect((await (await call()).json()).purged).toBe(0);
    expect(m.rpc).toHaveBeenCalledWith('purge_expired_sessions', { p_months: 12, p_limit: 100 });
  });

  it('kicks the workers before the purge, so a hanging Redis cannot delay the queue', async () => {
    const order: string[] = [];
    m.kick.mockImplementation(() => order.push('kick'));
    m.held.mockImplementation(async () => (order.push('held'), false));
    m.lease.mockResolvedValue(null);
    await call();
    expect(order[0]).toBe('kick');
  });

  it('logs what was purged and records the success time', async () => {
    m.lease.mockResolvedValue('tok');
    batches([4]);
    await call();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"sessions":4'));
    expect(m.set).toHaveBeenCalledWith('retention-purge-ok', expect.any(Number));
  });

  it('marks the day done for 26 hours only when a fresh check finds nothing due', async () => {
    m.lease.mockResolvedValue('tok');
    batches([12]);
    await call();
    expect(m.publish).toHaveBeenCalledWith(
      'retention-purge-running',
      'tok',
      expect.stringMatching(doneKey),
      93600,
    );
    expect(m.releaseLease).toHaveBeenCalledWith('retention-purge-running', 'tok');
    expect(m.set).toHaveBeenCalledWith('retention-purge-ok', expect.any(Number));
  });

  it('does not mark the day done after a short batch while due work remains (skip-locked rows)', async () => {
    m.lease.mockResolvedValue('tok');
    m.due = true;
    batches([0]);
    await call();
    expect(m.publish).not.toHaveBeenCalled();
    expect(m.set).not.toHaveBeenCalled();
    expect(m.releaseLease).toHaveBeenCalledWith('retention-purge-running', 'tok');
  });

  it('keeps purging past a full batch of 100, and stops at the first short one', async () => {
    m.lease.mockResolvedValue('tok');
    batches([100, 100, 37]);
    expect((await (await call()).json()).purged).toBe(237);
    expect(purges()).toHaveLength(3);
    expect(m.publish).toHaveBeenCalledWith(
      'retention-purge-running',
      'tok',
      expect.stringMatching(doneKey),
      93600,
    );
  });

  it('gives the lease back after the call cap, so the next minute carries on', async () => {
    m.lease.mockResolvedValue('tok');
    batches(Array(80).fill(100));
    expect((await (await call()).json()).purged).toBe(5000);
    expect(purges()).toHaveLength(50);
    expect(m.releaseLease).toHaveBeenCalledWith('retention-purge-running', 'tok');
    expect(m.publish).not.toHaveBeenCalled();
    expect(m.set).not.toHaveBeenCalled();
  });

  it('starts no purge call past the time reserve, and gives the lease back', async () => {
    m.lease.mockResolvedValue('tok');
    let now = Date.parse('2026-12-08T03:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    m.rpc.mockImplementation(async (name: string) => {
      if (name !== 'purge_expired_sessions') return { data: 0, error: null };
      now += 100_000; // each full batch takes 100 seconds
      return { data: 100, error: null };
    });
    await call();
    expect(purges()).toHaveLength(2);
    expect(m.releaseLease).toHaveBeenCalledWith('retention-purge-running', 'tok');
  });

  it.each([
    ['an error on the first call', ['error'] as const],
    ['an error after a full batch', [100, 'error'] as const],
    ['a thrown transport error', [100, new Error('fetch failed')] as const],
  ])('cools down for five minutes after %s, never 26 hours', async (_name, sizes) => {
    m.lease.mockResolvedValue('tok');
    batches([...sizes]);
    const body = await (await call()).json();
    expect(body.purged).toBeNull();
    expect(m.publish).toHaveBeenCalledWith(
      'retention-purge-running',
      'tok',
      'retention-purge-cooldown',
      300,
    );
    expect(m.publish).not.toHaveBeenCalledWith(
      'retention-purge-running',
      'tok',
      expect.stringMatching(doneKey),
      expect.anything(),
    );
    // The lease is kept (owner-checked) for the cooldown, not released into a second purge.
    expect(m.renew).toHaveBeenCalledWith('retention-purge-running', 'tok', 300);
    expect(m.releaseLease).not.toHaveBeenCalled();
    expect(m.set).not.toHaveBeenCalled();
  });

  it('purges nothing and writes nothing when the lease is lost mid-run', async () => {
    m.lease.mockResolvedValue('tok');
    m.renew.mockResolvedValue(false);
    await call();
    expect(purges()).toHaveLength(0);
    expect(m.publish).not.toHaveBeenCalled();
    expect(m.set).not.toHaveBeenCalled();
    expect(m.releaseLease).not.toHaveBeenCalled();
  });

  it('writes no success marker when the atomic publish finds the lease gone', async () => {
    m.lease.mockResolvedValue('tok');
    m.publish.mockResolvedValue(false);
    batches([12]);
    await call();
    expect(purges()).toHaveLength(1);
    expect(m.set).not.toHaveBeenCalled();
  });

  it('checks the day marker and cooldown again once it holds the lease', async () => {
    m.lease.mockResolvedValue('tok');
    m.held.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    await call();
    expect(purges()).toHaveLength(0);
    expect(m.releaseLease).toHaveBeenCalledWith('retention-purge-running', 'tok');
  });

  it('stops without a backlog check or any marker when another purge holds the database lock', async () => {
    m.lease.mockResolvedValue('tok');
    m.rpc.mockImplementation(async (name: string) => ({
      data: name === 'purge_expired_sessions' ? null : false,
      error: null,
    }));
    await call();
    expect(m.rpc).not.toHaveBeenCalledWith('purge_backlog_exists', expect.anything());
    expect(m.publish).not.toHaveBeenCalled();
    expect(m.set).not.toHaveBeenCalled();
    expect(m.releaseLease).toHaveBeenCalledWith('retention-purge-running', 'tok');
  });

  it('alerts when the purge fails and has not succeeded for 3 days', async () => {
    m.lease.mockResolvedValue('tok');
    m.rpc.mockImplementation(async (name: string) =>
      name === 'purge_expired_sessions'
        ? { data: null, error: { message: 'boom' } }
        : { data: 0, error: null },
    );
    m.read.mockResolvedValue(new Date(Date.now() - 4 * 86_400_000).toISOString());
    await call();
    expect(m.alert).toHaveBeenCalledWith('retention_purge_stale', expect.anything());
    m.alert.mockClear();
    m.read.mockResolvedValue(new Date(Date.now() - 86_400_000).toISOString());
    await call();
    expect(m.alert).not.toHaveBeenCalled();
  });
});

describe('cron request-alert sweep', () => {
  it('re-queues unalerted callback requests when email is configured', async () => {
    m.lease.mockResolvedValue(null);
    m.email = true;
    m.rpc.mockImplementation(async (name: string) => ({
      data: name === 'queue_request_alerts' ? 2 : 0,
      error: null,
    }));
    expect((await (await call()).json()).requestAlertsQueued).toBe(2);
  });

  it('does not sweep with email off: the job could send nothing and would loop', async () => {
    m.lease.mockResolvedValue(null);
    await call();
    expect(m.rpc).not.toHaveBeenCalledWith('queue_request_alerts');
  });
});

describe('cron schedulers', () => {
  const queued = () =>
    m.rpc.mock.calls.map(([name]) => name).filter((n) => String(n).startsWith('queue_'));
  const at = (iso: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });

  it('asks for digests and follow-ups only on the quarter hour', async () => {
    m.lease.mockResolvedValue(null);
    m.email = true;
    at('2026-12-08T10:07:30Z');
    await call();
    expect(queued()).toEqual(['queue_request_alerts']);
    m.rpc.mockClear();
    at('2026-12-08T10:15:05Z');
    await call();
    expect(queued().sort()).toEqual([
      'queue_event_digests',
      'queue_no_tap_followups',
      'queue_request_alerts',
    ]);
    vi.useRealTimers();
  });

  it('keeps going when one scheduler fails', async () => {
    m.lease.mockResolvedValue(null);
    m.rpc.mockImplementation(async (name: string) =>
      name === 'queue_event_digests'
        ? { data: null, error: { message: 'boom' } }
        : { data: 2, error: null },
    );
    at('2026-12-08T10:30:00Z');
    const body = await (await call()).json();
    expect(body).toMatchObject({ digestsQueued: 0, followupsQueued: 2 });
    vi.useRealTimers();
  });
});

it('keeps the normal cron answer when the scheduled search fails', async () => {
  m.runEventSearch.mockRejectedValue(new Error('fictional outage'));
  expect((await call()).status).toBe(200);
  expect(m.kick).toHaveBeenCalledOnce();
  expect(m.runEventSearch).not.toHaveBeenCalled();
  await m.after.mock.calls[0]![0]();
  expect(m.runEventSearch).toHaveBeenCalledOnce();
});
