import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  env: { PLAN_PITCH_ENABLED: true, PERSON_ENRICH_ENABLED: true, APIFY_TOKEN: 't' } as Record<
    string,
    unknown
  >,
  session: vi.fn(),
  rpc: vi.fn(),
  budget: vi.fn(),
  kick: vi.fn(),
  disabled: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/env', () => ({ env: m.env }));
vi.mock('@/lib/ai/models', () => ({ enrichmentDisabled: m.disabled }));
vi.mock('@/lib/security/budget', () => ({ spendDailyBudget: m.budget }));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: m.kick }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => {
      const q = { select: () => q, eq: () => q, maybeSingle: () => m.session() };
      return q;
    },
    rpc: m.rpc,
  }),
}));

import { requeuePitchForProfile } from '@/lib/enrich/person/deps';

const S = '11111111-1111-4111-8111-111111111111';
const live = {
  details_completed_at: '2026-12-01T00:00:00Z',
  problems: [],
  custom_problems: 'Slow quotes',
  pitch_guidance: 'shorter, warmer',
};

beforeEach(() => {
  vi.resetAllMocks();
  m.env.PLAN_PITCH_ENABLED = true;
  m.session.mockResolvedValue({ data: live, error: null });
  m.rpc.mockResolvedValue({ data: {}, error: null });
  m.budget.mockResolvedValue(null);
  m.kick.mockResolvedValue({});
  m.disabled.mockReturnValue(false);
});

describe('requeuePitchForProfile', () => {
  it("re-queues the pitch and keeps the rep's style request", async () => {
    expect(await requeuePitchForProfile(S, 'u1')).toBe(true);
    expect(m.rpc).toHaveBeenCalledWith('requeue_enrichment', {
      p_session_id: S,
      p_user_id: 'u1',
      p_guidance: 'shorter, warmer',
    });
  });

  it('does nothing when the plan step is off (nothing reads the facts)', async () => {
    m.env.PLAN_PITCH_ENABLED = false;
    expect(await requeuePitchForProfile(S, 'u1')).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('does nothing without details or a conversation, or over budget', async () => {
    m.session.mockResolvedValue({ data: { ...live, details_completed_at: null }, error: null });
    expect(await requeuePitchForProfile(S, 'u1')).toBe(false);
    m.session.mockResolvedValue({ data: { ...live, custom_problems: null }, error: null });
    expect(await requeuePitchForProfile(S, 'u1')).toBe(false);
    m.session.mockResolvedValue({ data: live, error: null });
    m.budget.mockResolvedValue(new Response(null, { status: 429 }));
    expect(await requeuePitchForProfile(S, 'u1')).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('never throws when the re-queue fails', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { code: 'P0001' } });
    expect(await requeuePitchForProfile(S, 'u1')).toBe(false);
  });
});
