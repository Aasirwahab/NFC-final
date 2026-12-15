import { expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const rows: Record<string, unknown> = {
  sessions: {
    status: 'viewed',
    first_viewed_at: null,
    user_id: 'u',
    event_id: 'e',
    prospect_name: 'Ann',
    linkedin_url: null,
    prospect_email: null,
    problems: [],
    custom_problems: null,
  },
  profiles: { full_name: 'Rep' },
  business_profiles: { company_name: 'Co' },
  events: { name: 'Unsorted' },
};
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.maybeSingle = async () => ({ data: rows[table], error: null });
      return chain;
    },
  }),
}));

import { productionFollowupDeps } from '@/lib/followup/deps';

it('never hands the internal Unsorted event name to the draft', async () => {
  const data = await productionFollowupDeps().load('s1');
  expect(data?.eventName).toBeNull();
});

it('keeps a real event name', async () => {
  rows.events = { name: 'Property Nexus' };
  const data = await productionFollowupDeps().load('s1');
  expect(data?.eventName).toBe('Property Nexus');
});
