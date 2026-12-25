import { beforeEach, expect, it, vi } from 'vitest';
import { savePitchVoiceAction } from '@/app/(app)/settings/actions';

const mocks = vi.hoisted(() => ({ before: vi.fn(), update: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/db/server', () => ({ requireRep: async () => ({ userId: 'rep-1' }) }));
vi.mock('@/lib/env', () => ({ env: { PITCH_V14_ENABLED: false } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: mocks.before }) }),
      update: (row: unknown) => {
        mocks.update(row);
        return { eq: () => ({ select: async () => ({ data: [{ id: 'rep-1' }], error: null }) }) };
      },
    }),
  }),
}));

const save = (review: boolean) => {
  const form = new FormData();
  form.set('pitch_tone', 'warm');
  if (review) form.set('review_before_live', 'on');
  return savePitchVoiceAction({}, form);
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: 2, error: null });
});

it('approves already-live pages when review is turned on', async () => {
  mocks.before.mockResolvedValue({ data: { review_before_live: false } });
  expect(await save(true)).toEqual({ saved: true });
  expect(mocks.rpc).toHaveBeenCalledWith('enable_review_before_live', { p_user_id: 'rep-1' });
});

it('does not touch approvals when review was already on, or is off', async () => {
  mocks.before.mockResolvedValue({ data: { review_before_live: true } });
  await save(true);
  mocks.before.mockResolvedValue({ data: { review_before_live: false } });
  await save(false);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('turns review on only through the function, never with the voice update', async () => {
  mocks.before.mockResolvedValue({ data: { review_before_live: false } });
  await save(true);
  expect(mocks.update).toHaveBeenCalledWith(
    expect.not.objectContaining({ review_before_live: true }),
  );
});

it('reports an error and leaves review as it was when enabling fails', async () => {
  mocks.before.mockResolvedValue({ data: { review_before_live: false } });
  mocks.rpc.mockResolvedValue({ data: null, error: { message: 'x' } });
  expect(await save(true)).toEqual({ error: expect.stringContaining('Nothing changed') });
  expect(mocks.update).not.toHaveBeenCalledWith(
    expect.objectContaining({ review_before_live: true }),
  );
});

it('ignores a writing sample while the new styles are switched off', async () => {
  mocks.before.mockResolvedValue({ data: { review_before_live: false } });
  const form = new FormData();
  form.set('pitch_tone', 'mine');
  form.set('pitch_sample', 'x');
  expect(await savePitchVoiceAction({}, form)).toEqual({ saved: true });
  expect(mocks.update).toHaveBeenCalledWith(expect.not.objectContaining({ pitch_sample: 'x' }));
});
