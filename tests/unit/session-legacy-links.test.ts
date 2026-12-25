import { beforeEach, describe, expect, it, vi } from 'vitest';

const ID = '11111111-1111-4111-8111-111111111111';
const mocks = vi.hoisted(() => ({
  row: null as { linkedin_url: string | null; prospect_website: string | null } | null,
  rpc: vi.fn(),
  owner: [] as unknown[],
}));
vi.mock('@/lib/env', () => ({ env: { TIMINGS_ENABLED: false } }));
vi.mock('@/lib/ai/models', () => ({ enrichmentDisabled: () => false }));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: () => false }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: (column: string, value: unknown) => (mocks.owner.push([table, column, value]), q),
        in: () => q,
        is: () => q,
        limit: async () => ({ data: [], error: null }),
        maybeSingle: async () => ({ data: mocks.row, error: null }),
      };
      return q;
    },
    rpc: mocks.rpc,
  }),
}));
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => void fn(),
}));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: vi.fn() }));
vi.mock('@/lib/security/rate-limit', () => ({
  checkDailyBudget: async () => ({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 }),
}));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));

import { PATCH } from '@/app/api/sessions/[id]/route';
import { OFFLINE_OWNER_HEADER } from '@/lib/offline/contract';
import { grandfatherLinks } from '@/lib/schemas/sessions';

const save = (body: Record<string, unknown>, owner?: string) =>
  PATCH(
    new Request('http://localhost/api/sessions/x', {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        ...(owner ? { [OFFLINE_OWNER_HEADER]: owner } : {}),
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: ID }) },
  );

const legacy = {
  linkedin_url: 'http://www.linkedin.com/company/acme',
  prospect_website: 'lnkd.in',
};

beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: { id: ID }, error: null });
  mocks.row = { ...legacy };
  mocks.owner = [];
});

describe('grandfatherLinks', () => {
  it('accepts an unchanged legacy value and keeps it as it is', () => {
    const out = grandfatherLinks({ prospect_name: 'Ana', ...legacy }, { ...legacy });
    expect(out?.linkedin_url).toBe(legacy.linkedin_url);
    expect(out?.prospect_website).toBe('lnkd.in');
    expect(out?.prospect_name).toBe('Ana');
  });

  it('refuses a changed value that fails the strict rule', () => {
    expect(
      grandfatherLinks({ ...legacy, linkedin_url: 'http://example.com/x' }, { ...legacy }),
    ).toBeNull();
    expect(grandfatherLinks({ ...legacy, prospect_website: '10.0.0.1' }, { ...legacy })).toBeNull();
  });

  it("still normalises a link that passes today's rules beside an unchanged legacy website", () => {
    const out = grandfatherLinks(
      { ...legacy, linkedin_url: 'linkedin.com/in/ana-b' },
      { ...legacy },
    );
    expect(out?.linkedin_url).toBe('https://linkedin.com/in/ana-b');
    expect(out?.prospect_website).toBe('lnkd.in');
  });

  it('refuses a bad email even beside a legacy link', () => {
    expect(grandfatherLinks({ ...legacy, prospect_email: 'nope' }, { ...legacy })).toBeNull();
  });
});

describe('PATCH with a legacy stored row', () => {
  it('saves an unrelated edit when the stored links are sent back unchanged', async () => {
    const r = await save({ prospect_name: 'Ana', custom_problems: 'Delivery delays', ...legacy });
    expect(r.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({
        p_details: expect.objectContaining({ linkedin_url: legacy.linkedin_url }),
      }),
    );
    // Read for this rep's own row only.
    expect(mocks.owner).toContainEqual(['sessions', 'user_id', 'u1']);
  });

  it('refuses a changed bad link, and does not call the save', async () => {
    const r = await save({ ...legacy, linkedin_url: 'http://example.com/in/x' });
    expect(r.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('refuses a bad link on a row with nothing stored (not this rep, or new)', async () => {
    mocks.row = null;
    expect((await save({ ...legacy })).status).toBe(400);
  });

  const bookingEmail = {
    ...legacy,
    prospect_email: 'ana@example.test',
    capture_run: true,
    capture_email_shared: true,
    offline: { expected_revision: 2, save_id: ID },
  };

  it('keeps the capture matcher, revision token and shared-email flag for unchanged legacy links', async () => {
    mocks.rpc.mockResolvedValue({
      data: { session: { id: ID, details_revision: 3 } },
      error: null,
    });
    const response = await save(bookingEmail, 'u1');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ revision: 3 });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(
      'save_captured_details',
      expect.objectContaining({
        p_expected_revision: 2,
        p_save_id: ID,
        p_details: expect.objectContaining({
          ...legacy,
          prospect_email: 'ana@example.test',
          capture_email_shared: true,
        }),
      }),
    );
    expect(mocks.owner).toContainEqual(['sessions', 'user_id', 'u1']);
  });

  it('rejects a changed legacy link in a shared email save', async () => {
    expect((await save({ ...bookingEmail, prospect_website: '10.0.0.1' }, 'u1')).status).toBe(422);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
