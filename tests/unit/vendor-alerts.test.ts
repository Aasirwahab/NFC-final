import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  alert: vi.fn(),
  env: { MODEL_PROVIDER: 'openrouter' },
}));

vi.mock('@/lib/alert', () => ({ alert: mocks.alert }));
vi.mock('@/lib/env', () => ({ env: mocks.env }));

import { alert as sendAlert } from '@/lib/alert';
import { reportAiProviderFailure, resetAiProviderAlerts } from '@/lib/ai/provider-alert';
import { createApifyProvider, resetApifyAlerts } from '@/lib/enrich/person/apify';

const profileUrl = 'https://www.linkedin.com/in/example-person';

beforeEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(sendAlert).mockReset();
  resetApifyAlerts();
  resetAiProviderAlerts();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Apify developer alerts', () => {
  it.each([401, 402, 403, 429])(
    'alerts on HTTP %i, throttled by status for an hour',
    async (status) => {
      const fetchMock = vi.fn(async () => new Response('no', { status }));
      vi.stubGlobal('fetch', fetchMock);
      const provider = createApifyProvider({ token: 'private-token' });

      await expect(provider.fetchProfile(profileUrl)).rejects.toMatchObject({ status });
      await expect(provider.fetchProfile(profileUrl)).rejects.toMatchObject({ status });
      expect(sendAlert).toHaveBeenCalledTimes(1);
      expect(sendAlert).toHaveBeenCalledWith('apify_unavailable', {
        status,
        reason: `http_${status}`,
      });

      vi.useFakeTimers();
      vi.setSystemTime(Date.now() + 3_600_001);
      await expect(provider.fetchProfile(profileUrl)).rejects.toMatchObject({ status });
      expect(sendAlert).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(vi.mocked(sendAlert).mock.calls)).not.toContain('private-token');
    },
  );

  it.each([
    ['network', () => new Error('network failed')],
    ['timeout', () => new DOMException('request timed out', 'TimeoutError')],
  ])('alerts on a %s only after three consecutive failures', async (reason, makeError) => {
    const fetchMock = vi.fn(async () => {
      throw makeError();
    });
    vi.stubGlobal('fetch', fetchMock);
    const provider = createApifyProvider({ token: 't' });

    for (let i = 0; i < 2; i += 1)
      await expect(provider.fetchProfile(profileUrl)).rejects.toThrow();
    expect(sendAlert).not.toHaveBeenCalled();
    await expect(provider.fetchProfile(profileUrl)).rejects.toThrow();
    expect(sendAlert).toHaveBeenCalledWith('apify_unavailable', {
      status: null,
      reason,
    });
  });
});

describe('AI provider developer alerts', () => {
  it.each([
    [401, 'auth'],
    [402, 'quota'],
    [403, 'auth'],
    [429, 'rate_limited'],
    [503, 'server_error'],
  ])('reports status %i with safe metadata and throttles the same reason', (status, reason) => {
    const error = Object.assign(new Error('contains private prompt and key'), {
      statusCode: status,
    });
    reportAiProviderFailure(error, 'vendor/model');
    reportAiProviderFailure(error, 'vendor/model');

    expect(sendAlert).toHaveBeenCalledTimes(1);
    expect(sendAlert).toHaveBeenCalledWith('ai_provider_unavailable', {
      provider: 'openrouter',
      model: 'vendor/model',
      status,
      reason,
    });
    expect(JSON.stringify(vi.mocked(sendAlert).mock.calls)).not.toMatch(/private prompt|key/);
  });

  it('ignores unrelated failures and sends again after an hour', () => {
    reportAiProviderFailure(Object.assign(new Error(), { statusCode: 400 }), 'vendor/model');
    expect(sendAlert).not.toHaveBeenCalled();

    const error = Object.assign(new Error(), { statusCode: 429 });
    reportAiProviderFailure(error, 'vendor/model');
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 3_600_001);
    reportAiProviderFailure(error, 'vendor/model');
    expect(sendAlert).toHaveBeenCalledTimes(2);
  });
});
