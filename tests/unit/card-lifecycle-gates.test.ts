import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  card: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/auth/staff', () => ({ requireStaff: async () => ({ email: 'staff@x.co' }) }));
vi.mock('@/lib/ops/audit', () => ({ audit: vi.fn() }));
vi.mock('@/lib/ops/verify', () => ({ verifyCardTap: vi.fn() }));
vi.mock('@/lib/cards/issue-batch', () => ({ issueBatch: vi.fn() }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: mocks.rpc,
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ['eq', 'is', 'select']) chain[m] = () => chain;
      if (table === 'cards') {
        chain.update = (values: unknown) => {
          mocks.update(values);
          return {
            eq: () => ({ eq: () => ({ is: () => ({ select: async () => ({ data: [] }) }) }) }),
          };
        };
        chain.maybeSingle = async () => ({ data: mocks.card() });
      } else chain.maybeSingle = async () => ({ data: null });
      return chain;
    },
  }),
}));

import { resetCardAction } from '@/app/(ops)/ops/actions';

beforeEach(() => vi.resetAllMocks());

describe('resetCardAction', () => {
  it('clears the sticker serial along with written and verified', async () => {
    const form = new FormData();
    form.set('code', 'K7M3PQ2X');
    form.set('batchId', '');
    await resetCardAction(form);
    expect(mocks.update).toHaveBeenCalledWith({
      written_at: null,
      verified_at: null,
      tag_uid: null,
    });
  });
});
