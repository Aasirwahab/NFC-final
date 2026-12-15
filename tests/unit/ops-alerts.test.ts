import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  isStaff: true,
  audit: vi.fn(),
  updated: [] as unknown[],
  rows: [{ id: 7 }] as { id: number }[],
  error: null as { code: string } | null,
}));

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth/staff', () => ({
  requireStaff: async () => {
    if (!m.isStaff) throw new Error('NOT_FOUND');
    return { userId: 's', email: 'staff@insignar.com' };
  },
}));
vi.mock('@/lib/ops/audit', () => ({ audit: m.audit }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => ({
      update: (v: unknown) => {
        m.updated.push(v);
        const chain = {
          eq: () => chain,
          is: () => chain,
          select: async () => ({ data: m.rows, error: m.error }),
        };
        return chain;
      },
    }),
  }),
}));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/ops/data', () => ({ listReps: async () => [] }));

import { resolveAlertAction } from '@/app/(ops)/ops/actions';

const form = (id: string) => {
  const f = new FormData();
  f.set('id', id);
  return f;
};

beforeEach(() => {
  m.isStaff = true;
  m.updated = [];
  m.error = null;
  m.audit.mockReset();
});

describe('resolveAlertAction', () => {
  it('lets staff resolve an alert and audits it', async () => {
    await resolveAlertAction(form('7'));
    expect(m.updated).toHaveLength(1);
    expect(m.updated[0]).toMatchObject({ resolved_by: 'staff@insignar.com' });
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'resolve_alert' }));
  });

  it('404s a rep who is not staff, and changes nothing', async () => {
    m.isStaff = false;
    await expect(resolveAlertAction(form('7'))).rejects.toThrow('NOT_FOUND');
    expect(m.updated).toHaveLength(0);
  });

  it('ignores a bad id', async () => {
    await resolveAlertAction(form('abc'));
    expect(m.updated).toHaveLength(0);
  });

  it('surfaces a database failure instead of treating it as a no-op', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    m.error = { code: 'XX000' };
    await expect(resolveAlertAction(form('7'))).rejects.toThrow(
      'REDIRECT:/ops?error=alert_resolve_failed',
    );
    expect(m.audit).not.toHaveBeenCalled();
  });
});
