import { beforeEach, describe, expect, it, vi } from 'vitest';
import { savePortfolioAction } from '@/app/(app)/settings/actions';
import { saveStepAction } from '@/app/(app)/welcome/actions';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getSetup: vi.fn(),
  saveReading: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/db/server', () => ({ requireRep: async () => ({ userId: 'rep' }) }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ from: mocks.from }) }));
vi.mock('@/lib/env', () => ({ env: { ONBOARDING_ENABLED: true } }));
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
});

describe('saving the contact shown during setup', () => {
  function save(
    before: { contact_email: string | null; phone: string | null },
    shown: string,
    value: string,
  ) {
    const updated = vi.fn().mockReturnValue({ eq: () => query });
    const query = {
      eq: () => query,
      is: () => query,
      select: async () => ({ data: [{ id: 'rep' }], error: null }),
    };
    mocks.from.mockImplementation((table) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: table === 'profiles' ? { booking_url: null, ...before } : null,
            error: null,
          }),
          order: async () => ({ data: [], error: null }),
        }),
      }),
      update: updated,
    }));
    const form = new FormData();
    form.set('contact_before', shown);
    form.set('contact', value);
    return { result: saveStepAction(1, form), updated };
  }

  it('alerts the rep before replacing a phone that was hidden behind their email', async () => {
    const { result, updated } = save({ contact_email: email, phone }, email, newPhone);
    await expect(result).resolves.toMatchObject({
      ok: false,
      errors: { contact: expect.any(String) },
    });
    expect(updated).not.toHaveBeenCalled();
  });

  it('lets the rep clear the displayed email while preserving the hidden phone', async () => {
    const { result, updated } = save({ contact_email: email, phone }, email, '');
    await expect(result).resolves.toEqual({ ok: true });
    expect(updated).toHaveBeenCalledWith({ linkedin_url: null, contact_email: null });
  });

  it('lets the rep switch from a displayed email to a phone when the phone is empty', async () => {
    const { result, updated } = save({ contact_email: email, phone: null }, email, newPhone);
    await expect(result).resolves.toEqual({ ok: true });
    expect(updated).toHaveBeenCalledWith({
      linkedin_url: null,
      contact_email: null,
      phone: newPhone,
    });
  });

  it('keeps a phone when the displayed email was removed elsewhere before the rep cleared it', async () => {
    const { result, updated } = save({ contact_email: null, phone }, email, '');
    await expect(result).resolves.toEqual({ ok: true });
    expect(updated).toHaveBeenCalledWith({ linkedin_url: null });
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
