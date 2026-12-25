import { beforeEach, describe, expect, it, vi } from 'vitest';

const ID = '11111111-1111-4111-8111-111111111111';
const mocks = vi.hoisted(() => ({
  limit: vi.fn(),
  jobs: [] as unknown[],
  deletionMarker: null as { session_id: string } | null,
  rpc: vi.fn(),
  kick: vi.fn(),
  after: vi.fn((fn: () => unknown) => void fn()),
  disabled: false,
  env: {
    TIMINGS_ENABLED: false,
    EMAIL_FINDER_ENABLED: false,
    ANYMAIL_FINDER_API_KEY: 'dummy',
    WORKER_SECRET: 'made-up-key-only-for-local-tests',
  },
  session: { id: '11111111-1111-4111-8111-111111111111' } as {
    id: string;
    card_id?: string | null;
    details_completed_at?: string;
    problems?: string[];
    custom_problems?: string;
  } | null,
  nullChecks: [] as [string, unknown][],
}));
vi.mock('@/lib/env', () => ({ env: mocks.env }));
vi.mock('@/lib/ai/models', () => ({ enrichmentDisabled: () => mocks.disabled }));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: () => false }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        is: (column: string, value: unknown) => (mocks.nullChecks.push([column, value]), q),
        limit: async () => ({ data: mocks.jobs, error: null }),
        maybeSingle: async () => ({
          data: table === 'deleted_session_markers' ? mocks.deletionMarker : mocks.session,
          error: null,
        }),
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
import { issueScanReceipt } from '@/lib/enrich/email/scan-receipt';
import { OFFLINE_OWNER_HEADER } from '@/lib/offline/contract';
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
  mocks.deletionMarker = null;
  mocks.disabled = false;
  mocks.env.EMAIL_FINDER_ENABLED = false;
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

it('lets a conversational offline join replay reach the writer after its source was deleted', async () => {
  const joinedId = '22222222-2222-4222-8222-222222222222';
  mocks.session = null;
  mocks.deletionMarker = { session_id: ID };
  mocks.rpc.mockResolvedValue({ data: { joinedId }, error: null });
  const response = await PATCH(
    new Request('http://localhost/api/sessions/' + ID, {
      method: 'PATCH',
      headers: { [OFFLINE_OWNER_HEADER]: 'u1' },
      body: JSON.stringify({
        offline: { expected_revision: 1, save_id: ID },
        join_capture: joinedId,
        capture_run: true,
        problems: ['Pricing'],
      }),
    }),
    { params: Promise.resolve({ id: ID }) },
  );
  expect(await response.json()).toEqual({ revision: 2, joinedId });
  expect(mocks.rpc).toHaveBeenCalledWith(
    'save_captured_details',
    expect.objectContaining({ p_join: joinedId }),
  );
  expect(mocks.limit).not.toHaveBeenCalled();
});

it.each([{ finder_card: true }, { finder_profile: true }])(
  'ignores obsolete finder flags %j',
  async (flag) => {
    mocks.env.EMAIL_FINDER_ENABLED = true;
    mocks.disabled = true;
    expect(
      (
        await patch({
          ...flag,
          prospect_name: 'Ada Example',
          prospect_website: 'example.test',
          linkedin_url: 'https://www.linkedin.com/in/ada-example',
        })
      ).status,
    ).toBe(200);
    expect(mocks.after).not.toHaveBeenCalled();
  },
);

it.each([
  ['matching scan', 'u1', ID, 'Ada Example', 'example.test', 0, true],
  ['other rep', 'u2', ID, 'Ada Example', 'example.test', 0, false],
  [
    'other session',
    'u1',
    '22222222-2222-4222-8222-222222222222',
    'Ada Example',
    'example.test',
    0,
    false,
  ],
  ['changed name', 'u1', ID, 'Another Person', 'example.test', 0, false],
  ['changed domain', 'u1', ID, 'Ada Example', 'other.test', 0, false],
  ['expired', 'u1', ID, 'Ada Example', 'example.test', 601_000, false],
] as const)(
  'requires a valid scan receipt for %s',
  async (_label, owner, id, name, website, delay, canQueue) => {
    vi.useFakeTimers();
    try {
      mocks.env.EMAIL_FINDER_ENABLED = true;
      mocks.disabled = true;
      const receipt = issueScanReceipt(owner, id, { name, website });
      await vi.advanceTimersByTimeAsync(delay);
      mocks.rpc.mockResolvedValueOnce({
        data: {
          id: ID,
          details_revision: 1,
          prospect_name: 'Ada Example',
          prospect_website: 'example.test',
        },
        error: null,
      });
      expect(
        (
          await patch({
            prospect_name: 'Ada Example',
            prospect_website: 'example.test',
            scan_receipt: receipt,
          })
        ).status,
      ).toBe(200);
      const finderCalls = mocks.rpc.mock.calls.filter(([rpc]) => rpc === 'enqueue_email_finder');
      if (canQueue) {
        expect(finderCalls).toHaveLength(1);
        expect(finderCalls[0]?.[1]).toMatchObject({ p_session_id: ID, p_require_profile: false });
      } else {
        expect(finderCalls).toHaveLength(0);
      }
    } finally {
      vi.useRealTimers();
    }
  },
);
