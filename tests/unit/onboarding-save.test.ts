import { beforeEach, describe, expect, it, vi } from 'vitest';
import { savePortfolioAction } from '@/app/(app)/settings/actions';
import { approveSetup } from '@/app/(app)/welcome/approve';
import { beginReading, changeLink } from '@/app/(app)/welcome/drafts';
import { startReading } from '@/app/(app)/settings/site-reading';
import * as writes from '@/app/(app)/settings/profile-write';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getProfile: vi.fn(),
  rpc: vi.fn(),
  getSetup: vi.fn(),
  saveReading: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/db/server', () => ({ requireRep: async () => ({ userId: 'rep' }) }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({ from: mocks.from, rpc: mocks.rpc, storage: { from: vi.fn() } }),
}));
vi.mock('@/lib/db/rep', () => ({ getProfile: mocks.getProfile }));
vi.mock('@/lib/security/rate-limit', () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock('@/lib/env', () => ({
  env: {
    ONBOARDING_ENABLED: true,
    SETUP_AGENT_ENABLED: true,
    NEXT_PUBLIC_APP_URL: 'https://app.example',
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/app/(app)/settings/site-reading', () => ({ startReading: vi.fn() }));
vi.mock('@/lib/rep/onboarding-store', () => ({
  getSetup: mocks.getSetup,
  saveReading: mocks.saveReading,
  saveSetup: async () => true,
  advanceSetup: async () => true,
}));

const startedAt = '2026-12-24T10:00:00Z';
const site = { url: 'https://northwind.example/', startedAt, drafts: { company: 'Northwind' } };
const email = 'maya@example.test';
const phone = '+44 20 7946 0000';
const newPhone = '+44 20 7946 0001';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSetup.mockResolvedValue({ site });
  mocks.saveReading.mockResolvedValue(true);
  mocks.rpc.mockResolvedValue({ error: null });
  mocks.getProfile.mockResolvedValue({ full_name: 'Jo Example' });
});

describe('saving the contact shown during setup', () => {
  it('alerts the rep before replacing a phone hidden behind their email', async () => {
    mocks.getProfile.mockResolvedValue({ contact_email: email, phone });
    expect(await approveSetup('rep', { contact: newPhone }, email)).toContain('saved phone');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([
    [{ contact_email: email, phone }, '', { contact_email: null }],
    [{ contact_email: email, phone: null }, newPhone, { contact_email: null, phone: newPhone }],
    [{ contact_email: null, phone }, '', {}],
  ] as const)('only patches the displayed channel %#', async (before, value, expected) => {
    mocks.getProfile.mockResolvedValue(before);
    expect(await approveSetup('rep', { contact: value }, email)).toBeNull();
    expect(mocks.rpc.mock.calls[0]![1].p_data.profile).toEqual(expected);
  });
  it('needs no invented company or extra input when the website only has a pitch', async () => {
    const query = { eq: () => query, maybeSingle: async () => ({ data: null, error: null }) };
    mocks.from.mockReturnValue({ select: () => query });
    const changes = { website: 'desk.example', one_line: 'Find a desk' };
    mocks.rpc.mockResolvedValueOnce({ error: { message: 'failed' } });
    expect(await approveSetup('rep', changes, '')).toContain('Try again');
    expect(await approveSetup('rep', changes, '')).toBeNull();
    expect(mocks.rpc.mock.calls[1]![1].p_data.business).toEqual({
      company_name: '',
      website: 'https://desk.example/',
      tagline: 'Find a desk',
    });
  });
  it('rejects a stale tab after the account changes', async () => {
    expect(await approveSetup('other', { name: 'Someone' }, '')).toContain('Account changed');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('keeping website drafts from Portfolio', () => {
  function save(company: string, knowledge = '') {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const insert = vi.fn().mockResolvedValue({ error: null });
    const lookup = { eq: () => lookup, maybeSingle: async () => ({ data: null, error: null }) };
    mocks.from.mockReturnValue({ select: () => lookup, upsert, insert });
    const form = new FormData();
    form.set('company_name', company);
    form.set('services', '');
    form.set('kb_faq', knowledge);
    form.set('drafts_shown', startedAt);
    return { result: savePortfolioAction({}, form), upsert, insert };
  }

  it('saves with the drafted company cleared and no existing business profile', async () => {
    const { result, upsert } = save(' ');
    await expect(result).resolves.toEqual({ saved: true });
    expect(upsert).not.toHaveBeenCalled();
    expect(mocks.saveReading).toHaveBeenCalledWith(
      'rep',
      { url: site.url, startedAt },
      { status: 'kept', drafts: null },
    );
  });

  it('reports the save as successful if marking its drafts kept fails afterward', async () => {
    mocks.saveReading.mockRejectedValue(new Error('setup update failed'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { result, upsert, insert } = save('Northwind', 'Setup takes a week.');
      await expect(result).resolves.toEqual({ saved: true, warning: 'Drafts were not dismissed.' });
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({ website: site.url }),
        expect.anything(),
      );
      expect(insert).toHaveBeenCalledWith(
        expect.objectContaining({ content: 'Setup takes a week.' }),
      );
      expect(log).toHaveBeenCalled();
      expect(mocks.revalidatePath).toHaveBeenCalledWith('/settings/portfolio');
    } finally {
      log.mockRestore();
    }
  });

  it('warns when the draft row changed before it could be dismissed', async () => {
    mocks.saveReading.mockResolvedValue(false);
    await expect(save('Northwind').result).resolves.toEqual({
      saved: true,
      warning: 'Drafts were not dismissed.',
    });
  });
});

it('keeps the fifth reviewed topic and its offer together in the approval batch', async () => {
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    overrideTypes: () => ({ data: [], error: null }),
    data: [],
    error: null,
  };
  mocks.from.mockReturnValue(query);
  const topics = ['Hiring', 'Rota gaps', 'Training', '培训', 'التوظيف'];
  const changes = {
    ...Object.fromEntries(topics.map((t, i) => ['topic' + (i + 1), t])),
    headline5: 'New starter',
    step5_1: 'First call',
  };
  expect(await approveSetup('rep', changes, '')).toBeNull();
  expect(mocks.rpc.mock.calls[0]![1].p_data).toMatchObject({
    topics,
    cards: [{ topic: topics[4], headline: 'New starter', steps: ['First call'] }],
  });
});

it('saves only a canonical personal LinkedIn link in the approval', async () => {
  expect(await approveSetup('rep', { linkedin: 'linkedin.com/company/demo' }, '')).toBeTruthy();
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(
    await approveSetup('rep', { linkedin: 'uk.linkedin.com/in/demo-rep/?x=1' }, ''),
  ).toBeNull();
  expect(mocks.rpc.mock.calls[0]![1].p_data.profile).toEqual({
    linkedin_url: 'https://www.linkedin.com/in/demo-rep',
  });
  expect(await approveSetup('rep', { linkedin: '' }, '')).toBeNull();
  expect(mocks.rpc.mock.calls[1]![1].p_data.profile).toEqual({ linkedin_url: null });
});
it('skips booking checks and leaves the saved booking link out of unrelated approvals', async () => {
  const booking = vi.spyOn(writes, 'bookingChange');
  try {
    mocks.getProfile.mockResolvedValue({ booking_url: 'https://desk.example/book' });
    expect(await approveSetup('rep', { role: 'Sales' }, '')).toBeNull();
    expect(mocks.rpc.mock.calls[0]![1].p_data.profile).toEqual({ title: 'Sales' });
    expect(booking).not.toHaveBeenCalled();
  } finally {
    booking.mockRestore();
  }
});
it('starts a read with the checked website', async () => {
  await beginReading(' Desk.Example ', 'rep');
  expect(startReading).toHaveBeenCalledWith('rep', 'https://desk.example/');
});
it('locks deliberate blanks in the agent seed without sharing contact', async () => {
  await changeLink('rep', { role: '', contact: 'jo@example.test', name: 'Jo' });
  expect(mocks.rpc.mock.calls[0]![1].p_seed).toEqual({ role: '', name: 'Jo' });
});
it('clears a saved website without a company name', async () => {
  const query = {
    eq: () => query,
    maybeSingle: async () => ({ data: { company_name: '' }, error: null }),
  };
  mocks.from.mockReturnValue({ select: () => query });
  expect(await approveSetup('rep', { website: '' }, '')).toBeNull();
  expect(mocks.rpc.mock.calls[0]![1].p_data.business).toEqual({ company_name: '', website: null });
});
