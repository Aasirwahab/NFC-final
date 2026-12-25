import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ after: vi.fn(), notify: vi.fn(), rpc: vi.fn() }));
vi.mock('next/server', () => ({ after: m.after }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc: m.rpc }) }));
vi.mock('@/lib/alert-notify', () => ({ notifyStaff: m.notify }));

import { alert } from '@/lib/alert';

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  m.notify.mockResolvedValue('sent');
  m.rpc.mockResolvedValue({ error: null });
});

describe('alert', () => {
  it('registers the staff email with after() so the function stays alive until it is sent', async () => {
    alert('job_dead', { jobId: 'j1' });
    expect(m.after).toHaveBeenCalledTimes(1);
    await m.after.mock.calls[0]![0];
    expect(m.notify).toHaveBeenCalledWith('job_dead', { jobId: 'j1' });
  });

  it('still sends, and never throws, outside a request (after() throws)', async () => {
    m.after.mockImplementation(() => {
      throw new Error('after was called outside a request scope');
    });
    expect(() => alert('job_dead', {})).not.toThrow();
    await vi.waitFor(() => expect(m.notify).toHaveBeenCalledWith('job_dead', {}));
  });

  it('records the alert with a reason key and no secrets', async () => {
    alert('redis_degraded', {
      limit: 'chat',
      apiKey: 'sk-1',
      user_email: 'a@b.c',
      failedClosed: true,
    });
    await m.after.mock.calls[0]![0];
    expect(m.rpc).toHaveBeenCalledWith('record_staff_alert', {
      p_event: 'redis_degraded',
      p_key: 'chat',
      p_details: { limit: 'chat', failedClosed: true },
    });
  });

  it('still logs and emails when the insert fails or throws', async () => {
    m.rpc.mockRejectedValue(new Error('db down'));
    expect(() => alert('job_dead', { jobId: 'j1' })).not.toThrow();
    await m.after.mock.calls[0]![0];
    expect(m.notify).toHaveBeenCalledWith('job_dead', { jobId: 'j1' });
    expect(console.error).toHaveBeenCalled();
  });

  it('scrubs secret-looking values and reason keys, and drops risky keys', async () => {
    alert('job_dead', {
      reason: 'failed for bob@example.com',
      note: 'Bearer abc.def.ghi at https://u:p@host/x?token=1 call +44 7700 900123',
      blob: 'a'.repeat(40),
      hex: 'deadbeef'.repeat(4),
      errorText: 'x',
      ok: 'plain',
    });
    await m.after.mock.calls[0]![0];
    const args = m.rpc.mock.calls[0]![1];
    expect(args.p_key).toBe('failed for [redacted]');
    expect(args.p_details).toEqual({
      reason: 'failed for [redacted]',
      note: '[redacted] at [redacted] call [redacted]',
      blob: '[redacted]',
      hex: '[redacted]',
      ok: 'plain',
    });
  });
});

it('records each search provider and reason even when email is unavailable', async () => {
  m.notify.mockResolvedValue('skipped');
  alert('search_unavailable', { provider: 'serper', reason: 'http_401' });
  alert('search_unavailable', { provider: 'serpapi', reason: 'http_401' });
  alert('search_unavailable', { provider: 'serper', reason: 'http_402' });
  await Promise.all(m.after.mock.calls.map(([send]) => send));
  expect(m.rpc.mock.calls.map(([, fields]) => fields.p_key)).toEqual([
    'serper:http_401',
    'serpapi:http_401',
    'serper:http_402',
  ]);
});

it('groups crash repeats by class, route and release', async () => {
  const crash = { class: 'TypeError', route: '/c/[code]', release: 'abcdef123456', count: 1 };
  await alert('browser_crash', crash);
  await alert('browser_crash', crash);
  await alert('browser_crash', { ...crash, route: '/sessions/[id]/edit' });
  expect(m.rpc.mock.calls.map(([, fields]) => fields.p_key)).toEqual([
    'TypeError:abcdef123456:/c/[code]',
    'TypeError:abcdef123456:/c/[code]',
    'TypeError:abcdef123456:/sessions/[id]/edit',
  ]);
});
