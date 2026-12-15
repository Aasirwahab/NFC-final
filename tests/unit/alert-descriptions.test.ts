import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db/service', () => ({ serviceClient: vi.fn() }));

import { describeAlert } from '@/lib/ops/alerts';

describe('describeAlert', () => {
  it.each([
    'search_unavailable',
    'search_all_down',
    'apify_unavailable',
    'ai_provider_unavailable',
    'pitch_v13_cap_reached',
  ])('describes %s without the generic fallback', (event) => {
    expect(describeAlert(event)).not.toMatch(/system problem was logged/);
  });
  it('keeps the generic text for an unknown event', () => {
    expect(describeAlert('nope')).toMatch(/system problem was logged/);
  });
});
