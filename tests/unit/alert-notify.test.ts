import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  send: vi.fn(),
  claim: vi.fn(),
  release: vi.fn(),
  configured: true,
  env: { STAFF_EMAILS: ['a@x.test', 'b@x.test'] as string[] },
}));

vi.mock('@/lib/env', () => ({ env: m.env }));
vi.mock('@/lib/email/mailer', () => ({
  emailConfigured: () => m.configured,
  sendEmail: m.send,
}));
vi.mock('@/lib/security/once', () => ({ claimOnce: m.claim, releaseOnce: m.release }));

import { notifyStaff } from '@/lib/alert-notify';

beforeEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
  m.configured = true;
  m.env.STAFF_EMAILS = ['a@x.test', 'b@x.test'];
  m.send.mockResolvedValue('sent');
  m.claim.mockResolvedValue(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('notifyStaff', () => {
  it('emails every staff address for an alert worth waking up for', async () => {
    expect(await notifyStaff('queue_stalled', { staleQueued: 5 })).toBe('sent');
    expect(m.send).toHaveBeenCalledTimes(2);
    expect(m.send.mock.calls[0]![0]).toMatchObject({
      to: 'a@x.test',
      subject: '[INSIGNAR alert] queue_stalled',
    });
    expect(m.send.mock.calls[0]![0].text).toContain('"staleQueued": 5');
    expect(m.claim).toHaveBeenCalledWith('alert-email:queue_stalled', 3600);
  });

  it('covers each of the four events and ignores the rest', async () => {
    vi.useFakeTimers();
    for (const [i, event] of ['job_dead', 'daily_budget_exhausted', 'redis_degraded'].entries()) {
      vi.setSystemTime(new Date(`2026-12-0${i + 1}T10:00:00Z`));
      expect(await notifyStaff(event, {})).toBe('sent');
    }
    expect(await notifyStaff('something_else', {})).toBe('skipped');
  });

  it('sends one email per event type per hour (Redis claim)', async () => {
    m.claim.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2099-12-10T10:00:00Z'));
    expect(await notifyStaff('job_dead', {})).toBe('sent');
    // Another instance: its memory is empty but Redis says someone already sent it.
    vi.setSystemTime(new Date('2099-12-10T12:00:00Z'));
    expect(await notifyStaff('job_dead', {})).toBe('throttled');
  });

  it('also throttles in memory, so a Redis outage cannot cause a flood', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2099-12-11T10:00:00Z'));
    expect(await notifyStaff('redis_degraded', {})).toBe('sent');
    vi.setSystemTime(new Date('2099-12-11T10:30:00Z'));
    expect(await notifyStaff('redis_degraded', {})).toBe('throttled');
    vi.setSystemTime(new Date('2099-12-11T11:00:01Z'));
    expect(await notifyStaff('redis_degraded', {})).toBe('sent');
  });

  it('does nothing without email configured or staff addresses', async () => {
    m.configured = false;
    expect(await notifyStaff('job_dead', {})).toBe('skipped');
    m.configured = true;
    m.env.STAFF_EMAILS = [];
    expect(await notifyStaff('job_dead', {})).toBe('skipped');
    expect(m.send).not.toHaveBeenCalled();
  });

  it('never throws when the mailer fails', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2099-12-12T10:00:00Z'));
    m.send.mockRejectedValue(new Error('resend down'));
    await expect(notifyStaff('queue_stalled', {})).resolves.toBe('skipped');
  });

  it('releases the hourly claim and the memory guard when the send fails, so the next alert retries', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2099-12-13T10:00:00Z'));
    m.send.mockRejectedValueOnce(new Error('resend down'));
    expect(await notifyStaff('job_dead', {})).toBe('skipped');
    expect(m.release).toHaveBeenCalledWith('alert-email:job_dead');
    vi.setSystemTime(new Date('2099-12-13T10:01:00Z'));
    expect(await notifyStaff('job_dead', {})).toBe('sent');
  });

  it('names every limit that failed, including ones that arrived while throttled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2099-12-14T10:00:00Z'));
    m.claim.mockResolvedValue(true);
    // A throttled-by-memory call first would hide it; send the first, throttle the second.
    expect(await notifyStaff('redis_degraded', { limit: 'chat', reason: 'redis_error' })).toBe(
      'sent',
    );
    expect(m.send.mock.calls[0]![0].text).toContain('"limits": [\n    "chat"\n  ]');
    vi.setSystemTime(new Date('2099-12-14T10:10:00Z'));
    expect(await notifyStaff('redis_degraded', { limit: 'landingEmail' })).toBe('throttled');
    vi.setSystemTime(new Date('2099-12-14T11:10:00Z'));
    expect(await notifyStaff('redis_degraded', { limit: 'chat' })).toBe('sent');
    const text = m.send.mock.calls.at(-1)![0].text as string;
    expect(text).toContain('landingEmail');
    expect(text).toContain('chat');
  });
});

describe('search alert subjects', () => {
  it('uses a plain subject naming the provider and status', async () => {
    await notifyStaff('search_unavailable', { provider: 'serpapi', status: 429 });
    expect(m.send.mock.calls[0]![0].subject).toBe('INSIGNAR: web search is failing (serpapi, 429)');
  });

  it('uses plain subjects for Apify and AI provider alerts', async () => {
    await notifyStaff('apify_unavailable', { status: 402, reason: 'http_402' });
    await notifyStaff('ai_provider_unavailable', {
      provider: 'openrouter',
      model: 'vendor/model',
      status: 429,
      reason: 'rate_limited',
    });

    expect(m.send.mock.calls[0]![0].subject).toBe('INSIGNAR: profile lookup is failing');
    expect(m.send.mock.calls[2]![0].subject).toBe('INSIGNAR: AI provider is failing');
  });
});

it('dedupes search emails and idempotency keys per provider and reason', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2099-12-25T10:00:00Z'));
  const one = { provider: 'serper', reason: 'http_401' };
  expect(await notifyStaff('search_unavailable', one)).toBe('sent');
  expect(await notifyStaff('search_unavailable', one)).toBe('throttled');
  expect(await notifyStaff('search_unavailable', { ...one, provider: 'serpapi' })).toBe('sent');
  expect(await notifyStaff('search_unavailable', { ...one, reason: 'http_402' })).toBe('sent');
  expect(m.claim.mock.calls.map(([key]) => key)).toEqual([
    'alert-email:search_unavailable:serper:http_401',
    'alert-email:search_unavailable:serpapi:http_401',
    'alert-email:search_unavailable:serper:http_402',
  ]);
  expect(new Set(m.send.mock.calls.map(([mail]) => mail.idempotencyKey)).size).toBe(6);
});
