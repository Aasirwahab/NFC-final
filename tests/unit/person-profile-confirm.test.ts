import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/security/rate-limit', () => ({ checkDailyBudget: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: {} }));

const URL_A = 'https://www.linkedin.com/in/fictional-example';
const state = vi.hoisted(() => ({
  profile: null as Record<string, unknown> | null,
  session: null as Record<string, unknown> | null,
  update: vi.fn(),
  filters: [] as Array<[string, unknown]>,
  rows: [{ id: 's1' }] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: (table: string) => {
      const query: Record<string, unknown> = {
        select: () => query,
        eq: () => query,
        is: () => query,
        maybeSingle: async () => ({
          error: null,
          data: table === 'lead_profile' ? state.profile : state.session,
        }),
        update: (values: unknown) => {
          state.update(values);
          const w: Record<string, unknown> = {
            eq: (c: string, v: unknown) => (state.filters.push([c, v]), w),
            is: (c: string, v: unknown) => (state.filters.push([c, v]), w),
            select: () =>
              table === 'lead_profile'
                ? { maybeSingle: async () => ({ error: null, data: { session_id: 's1' } }) }
                : Promise.resolve({ error: null, data: state.rows }),
          };
          return w;
        },
      };
      return query;
    },
  }),
}));

import { confirmLeadProfileName } from '@/lib/enrich/person/deps';

beforeEach(() => {
  state.update.mockReset();
  state.filters = [];
  state.rows = [{ id: 's1' }];
  state.profile = { profile_name: 'Marah Example', status: 'done', url: URL_A };
  state.session = { prospect_name: 'Mara Example', linkedin_url: URL_A };
});

describe('confirmLeadProfileName', () => {
  it('sets the lead name to the profile spelling for a close match', async () => {
    expect(await confirmLeadProfileName('u1', 's1')).toEqual({ confirmed: 'Marah Example' });
    expect(state.update).toHaveBeenCalledWith({ prospect_name: 'Marah Example' });
  });

  it('binds finder confirmation to the confirmed company', async () => {
    state.session = {
      ...state.session,
      prospect_company: 'Example Co',
      prospect_website: 'https://example.test',
    };
    state.rows = [{ ...state.session, id: 's1', prospect_name: 'Marah Example' }];
    const confirmed = vi.fn();
    await confirmLeadProfileName('u1', 's1', confirmed);
    expect(state.update).toHaveBeenLastCalledWith({
      finder_confirmation: ['Marah Example', 'Example Co', 'https://example.test', URL_A],
    });
    expect(confirmed).toHaveBeenCalledOnce();
  });

  it('writes only while the name is unchanged and the lead is live', async () => {
    await confirmLeadProfileName('u1', 's1');
    expect(state.filters).toEqual(
      expect.arrayContaining([
        ['id', 's1'],
        ['user_id', 'u1'],
        ['prospect_name', 'Mara Example'],
        ['status', 'active'],
        ['erasure_requested_at', null],
      ]),
    );
  });

  it('reports "changed" when the row moved on (stale name, erasure requested)', async () => {
    state.rows = [];
    expect(await confirmLeadProfileName('u1', 's1')).toBe('changed');
  });

  it('refuses when the lead is erasure-requested at read time', async () => {
    state.session = null;
    expect(await confirmLeadProfileName('u1', 's1')).toBe('not_found');
    expect(state.update).not.toHaveBeenCalled();
  });

  it('strips control, zero-width and bidi characters and collapses whitespace', async () => {
    state.profile = {
      profile_name: '  Marah\u200B\u202E  \u0007Example\n ',
      status: 'done',
      url: URL_A,
    };
    expect(await confirmLeadProfileName('u1', 's1')).toEqual({ confirmed: 'Marah Example' });
    expect(state.update).toHaveBeenCalledWith({ prospect_name: 'Marah Example' });
  });

  it('refuses a name that is empty once cleaned', async () => {
    state.profile = { profile_name: '\u200B\u0000 \u202E', status: 'done', url: URL_A };
    expect(await confirmLeadProfileName('u1', 's1')).toBe('not_found');
    expect(state.update).not.toHaveBeenCalled();
  });

  it.each([
    ['profile removed', () => (state.profile = null)],
    ['not another rep’s session', () => (state.session = null)],
    [
      'different person',
      () => (state.session = { prospect_name: 'Alex Other', linkedin_url: URL_A }),
    ],
    [
      'already exact',
      () => (state.session = { prospect_name: 'Marah Example', linkedin_url: URL_A }),
    ],
    ['link changed', () => (state.session = { prospect_name: 'Mara Example', linkedin_url: null })],
  ])('changes nothing: %s', async (_label, arrange) => {
    arrange();
    expect(await confirmLeadProfileName('u1', 's1')).toBe('not_found');
    expect(state.update).not.toHaveBeenCalled();
  });
});
