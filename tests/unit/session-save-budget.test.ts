import { beforeEach, describe, expect, it, vi } from 'vitest';

const ID = '11111111-1111-4111-8111-111111111111';
const mocks = vi.hoisted(() => ({
  limit: vi.fn(),
  jobs: [] as unknown[],
  rpc: vi.fn(),
  kick: vi.fn(),
  after: vi.fn((fn: () => unknown) => void fn()),
  disabled: false,
  session: { id: '11111111-1111-4111-8111-111111111111' } as {
    id: string;
    card_id?: string | null;
    details_completed_at?: string;
    problems?: string[];
    custom_problems?: string;
  } | null,
  nullChecks: [] as [string, unknown][],
}));
vi.mock('@/lib/env', () => ({ env: { TIMINGS_ENABLED: false } }));
vi.mock('@/lib/ai/models', () => ({ enrichmentDisabled: () => mocks.disabled }));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: () => false }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        is: (column: string, value: unknown) => (mocks.nullChecks.push([column, value]), q),
        limit: async () => ({ data: mocks.jobs, error: null }),
        maybeSingle: async () => ({ data: mocks.session, error: null }),
      };
      return q;
    },
    rpc: mocks.rpc,
  }),
}));
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: mocks.after,
}));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: mocks.kick }));
vi.mock('@/lib/security/rate-limit', () => ({ checkDailyBudget: mocks.limit }));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));

import { PATCH } from '@/app/api/sessions/[id]/route';
import { PUT as editPitch } from '@/app/api/sessions/[id]/pitch/route';
import { POST as approvePitch } from '@/app/api/sessions/[id]/pitch/approve/route';
import { POST as regeneratePitch } from '@/app/api/sessions/[id]/re-enrich/route';
import { sessionDetailsSchema } from '@/lib/schemas/sessions';

const liveJob = (revision: number) => ({
  payload_revision: revision,
  sessions: {
    ...sessionDetailsSchema.parse({ prospect_name: 'Ana', problems: ['Late deliveries'] }),
    id: ID,
    details_completed_at: '2026-12-08T12:00:00Z',
    details_revision: 2,
  },
});

const save = (prospectName = 'Ana') =>
  patch({ prospect_name: prospectName, problems: ['Late deliveries'] });

const patch = (details: Record<string, unknown>) =>
  PATCH(
    new Request('http://localhost/api/sessions/x', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(details),
    }),
    { params: Promise.resolve({ id: ID }) },
  );

beforeEach(() => {
  vi.resetAllMocks();
  mocks.jobs = [];
  mocks.disabled = false;
  mocks.session = { id: ID };
  mocks.nullChecks = [];
  mocks.rpc.mockResolvedValue({ data: { id: ID }, error: null });
  mocks.limit.mockResolvedValue({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 });
});

describe('PATCH /api/sessions/[id] enrichment budget', () => {
  it('does not register background work for a save with lookups off and no pitch job', async () => {
    mocks.disabled = true;
    const response = await patch({
      prospect_name: 'Ana',
      problems: ['Late deliveries'],
      linkedin_url: 'https://www.linkedin.com/in/ana',
    });
    expect(response.status).toBe(200);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it('queues a pitch with only a typed conversation', async () => {
    expect((await patch({ custom_problems: 'Late deliveries' })).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({
        p_enqueue: true,
        p_details: expect.objectContaining({
          custom_problems: 'Late deliveries',
          prospect_name: null,
          prospect_email: null,
        }),
      }),
    );
  });

  it('saves with no topic but spends no budget and starts no pitch', async () => {
    expect(
      (await patch({ prospect_name: 'Ana', custom_problems: '  ', memorable_info: 'Private' }))
        .status,
    ).toBe(200);
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({ p_enqueue: false }),
    );
  });

  it('saves a card-free private note or empty lead without starting pitch generation', async () => {
    mocks.session = { id: ID, card_id: null };
    expect((await patch({ memorable_info: 'Private memory' })).status).toBe(200);
    expect((await patch({})).status).toBe(200);
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.kick).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({
        p_enqueue: false,
        p_details: expect.objectContaining({ memorable_info: 'Private memory' }),
      }),
    );
  });

  it('saves name, company and phone on a card lead with no topic, without starting a pitch', async () => {
    mocks.session = { id: ID, card_id: 'card-1' };
    const response = await patch({
      prospect_name: 'Ana',
      prospect_company: 'Bloom',
      prospect_phone: '+44 7700 900123',
    });
    expect(response.status).toBe(200);
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({ p_enqueue: false }),
    );
  });

  it('reports the same conversation error if a card is connected during a memory save', async () => {
    mocks.session = { id: ID, card_id: null };
    mocks.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { code: '40001', message: 'session_card_changed' },
      })
      .mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'details_missing' } });
    const response = await patch({ memorable_info: 'Private memory' });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: 'invalid_request',
      issues: [{ path: 'custom_problems' }],
    });
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('spends no budget on a session pending removal (or not live, or not the rep’s)', async () => {
    mocks.session = null;
    expect((await save()).status).toBe(404);
    expect(mocks.nullChecks).toContainEqual(['erasure_requested_at', null]);
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('saves the 61st lead but queues no enrich job when over budget', async () => {
    mocks.limit.mockResolvedValue({
      allowed: false,
      degraded: false,
      remaining: 0,
      retryAfter: 60,
    });
    const response = await save();
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({ p_enqueue: false }),
    );
    expect(mocks.kick).not.toHaveBeenCalled();
  });

  it('queues the job and kicks a worker while under budget', async () => {
    expect((await save()).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({ p_enqueue: true }),
    );
    expect(mocks.kick).toHaveBeenCalled();
  });

  it('reuses a paid live job for an identical save of the same revision', async () => {
    mocks.jobs = [liveJob(2)];
    const response = await save();
    expect(await response.json()).toEqual({ session: liveJob(2).sessions });
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.kick).toHaveBeenCalledOnce();
  });

  it('charges for identical details if the live job is for an older revision', async () => {
    mocks.jobs = [liveJob(1)];
    await save();
    expect(mocks.limit).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({ p_enqueue: true }),
    );
  });

  it('gates a changed save even if a job for the current revision is live', async () => {
    mocks.jobs = [liveJob(2)];
    mocks.limit.mockResolvedValue({
      allowed: false,
      degraded: false,
      remaining: 0,
      retryAfter: 60,
    });
    expect((await save('Bea')).status).toBe(200);
    expect(mocks.limit).toHaveBeenCalledWith('enrichment', 'u1', 60);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({ p_enqueue: false }),
    );
  });

  it('saves but queues nothing, and spends no budget, when no pitch model is configured', async () => {
    mocks.disabled = true;
    expect((await save()).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({ p_enqueue: false }),
    );
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.kick).not.toHaveBeenCalled();
  });
});

describe('pitch publication and regeneration', () => {
  const request = (body: Record<string, unknown>) =>
    new Request('http://localhost/api/sessions/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const route = { params: Promise.resolve({ id: ID }) };

  it('approves the displayed revision with only a conversation on the lead', async () => {
    mocks.session = { id: ID, details_completed_at: '2026-12-08', custom_problems: 'Long waits' };
    expect(
      (
        await approvePitch(
          request({ approved: true, seenRevision: 2, seenStatus: 'completed' }),
          route,
        )
      ).status,
    ).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'approve_pitch',
      expect.objectContaining({
        p_approved: true,
        p_seen_revision: 2,
      }),
    );
  });

  it('refuses to approve or regenerate a legacy lead with blank conversation', async () => {
    mocks.session = {
      id: ID,
      details_completed_at: '2026-12-08',
      problems: [],
      custom_problems: ' ',
    };
    expect((await approvePitch(request({ approved: true }), route)).status).toBe(409);
    expect((await regeneratePitch(request({}), route)).status).toBe(409);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.limit).not.toHaveBeenCalled();
  });

  it.each([
    { conversation: 'Long waits', status: 200 },
    { conversation: ' ', status: 409 },
  ])(
    'validates conversation before publishing a handwritten pitch ($status)',
    async ({ conversation, status }) => {
      mocks.rpc.mockImplementation(async (operation: string) => ({
        data:
          operation === 'enrichment_snapshot'
            ? {
                session: {
                  id: ID,
                  user_id: ID,
                  status: 'active',
                  details_revision: 2,
                  problems: [],
                  custom_problems: conversation,
                },
              }
            : { id: ID },
        error: null,
      }));

      const response = await editPitch(
        new Request('http://localhost/api/sessions/x/pitch', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: 'It was good to meet you. Let’s pick up our conversation about those long waits.',
          }),
        }),
        route,
      );
      expect(response.status).toBe(status);
      expect(mocks.rpc.mock.calls.some(([operation]) => operation === 'set_rep_pitch')).toBe(
        status === 200,
      );
    },
  );

  it('regenerates a lead whose only detail is the typed conversation', async () => {
    mocks.session = { id: ID, details_completed_at: '2026-12-08', custom_problems: 'Long waits' };
    expect((await regeneratePitch(request({}), route)).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'requeue_enrichment',
      expect.objectContaining({
        p_session_id: ID,
      }),
    );
  });
});
