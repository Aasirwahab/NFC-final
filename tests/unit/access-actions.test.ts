import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isStaff: true,
  audit: vi.fn(),
  update: vi.fn(),
  insert: vi.fn(),
  rows: [] as { id: string; email: string; approved_at?: string | null }[],
  configured: true,
  send: vi.fn(),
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
    if (!mocks.isStaff) throw new Error('NOT_FOUND');
    return { userId: 's', email: 'staff@insignar.com' };
  },
}));
vi.mock('@/lib/ops/audit', () => ({ audit: mocks.audit }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => ({
      update: (values: Record<string, unknown>) => {
        mocks.update(values);
        let col = '';
        let val = '';
        let waiting = false;
        const chain = {
          eq: (c: string, v: string) => {
            col = c;
            val = v;
            return chain;
          },
          is: () => {
            waiting = true;
            return chain;
          },
          select: async () => ({
            data: mocks.rows.filter(
              (r) => (r as Record<string, unknown>)[col] === val && (!waiting || !r.approved_at),
            ),
            error: null,
          }),
        };
        return chain;
      },
      select: () => ({
        eq: (col: string, v: string) => ({
          limit: async () => ({
            data: mocks.rows.filter((r) => (r as Record<string, unknown>)[col] === v),
            error: null,
          }),
        }),
      }),
      insert: (values: Record<string, unknown>) => {
        mocks.insert(values);
        return {
          select: () => ({ single: async () => ({ data: { id: 'new-id' }, error: null }) }),
        };
      },
    }),
  }),
}));

vi.mock('@/lib/email/mailer', () => ({
  emailConfigured: () => mocks.configured,
  sendEmail: (e: unknown) => mocks.send(e),
}));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://app.example.com' } }));

import {
  approveAccessAction,
  inviteAccessAction,
  revokeAccessAction,
} from '@/app/(ops)/ops/access/actions';

const ID = '11111111-1111-4111-8111-111111111111';
const f = (o: Record<string, string>) => {
  const d = new FormData();
  for (const [k, v] of Object.entries(o)) d.set(k, v);
  return d;
};

beforeEach(() => {
  mocks.isStaff = true;
  mocks.audit.mockReset();
  mocks.update.mockReset();
  mocks.insert.mockReset();
  mocks.send.mockReset();
  mocks.send.mockResolvedValue('sent');
  mocks.configured = true;
  mocks.rows = [{ id: ID, email: 'rep@example.com' }];
});

describe('access actions', () => {
  it('refuse non-staff before touching the table', async () => {
    mocks.isStaff = false;
    await expect(approveAccessAction(f({ id: ID }))).rejects.toThrow('NOT_FOUND');
    await expect(revokeAccessAction(f({ id: ID }))).rejects.toThrow('NOT_FOUND');
    await expect(inviteAccessAction(f({ name: 'A', email: 'a@example.com' }))).rejects.toThrow(
      'NOT_FOUND',
    );
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it('approve stamps approved_by with the staff email and audits', async () => {
    await expect(approveAccessAction(f({ id: ID }))).rejects.toThrow('done=approved');
    expect(mocks.update.mock.calls[0]![0]).toMatchObject({ approved_by: 'staff@insignar.com' });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'approve_access', actor: 'staff@insignar.com' }),
    );
  });

  it('revoke clears approval and audits', async () => {
    await expect(revokeAccessAction(f({ id: ID }))).rejects.toThrow('done=revoked');
    expect(mocks.update.mock.calls[0]![0]).toEqual({ approved_at: null, approved_by: null });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'revoke_access' }));
  });

  it('rejects a bad id and an unknown request without auditing', async () => {
    await expect(approveAccessAction(f({ id: 'nope' }))).rejects.toThrow('error=invalid');
    mocks.rows = [];
    await expect(approveAccessAction(f({ id: ID }))).rejects.toThrow('error=not_found');
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('invite approves an existing request without creating a second row', async () => {
    await expect(inviteAccessAction(f({ name: 'Rep', email: 'REP@example.com' }))).rejects.toThrow(
      'done=invited',
    );
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it('invite creates an approved row for a new email, lower-cased', async () => {
    mocks.rows = [];
    await expect(
      inviteAccessAction(f({ name: 'New Rep', email: 'New@Example.com' })),
    ).rejects.toThrow('done=invited');
    expect(mocks.insert.mock.calls[0]![0]).toMatchObject({
      name: 'New Rep',
      email: 'new@example.com',
      approved_by: 'staff@insignar.com',
    });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'invite_access' }));
  });

  it('invite rejects a malformed email', async () => {
    await expect(inviteAccessAction(f({ name: 'X', email: 'not-an-email' }))).rejects.toThrow(
      'error=invalid',
    );
  });

  describe('approval email', () => {
    it('sends once on approve, with the sign-up link', async () => {
      await expect(approveAccessAction(f({ id: ID }))).rejects.toThrow('done=approved');
      expect(mocks.send).toHaveBeenCalledTimes(1);
      expect(mocks.send.mock.calls[0]![0]).toMatchObject({
        to: 'rep@example.com',
        subject: "You're in: INSIGNAR early access",
        idempotencyKey: `access-approved-${ID}`,
      });
      expect(mocks.send.mock.calls[0]![0].text).toContain('https://app.example.com/sign-up');
    });

    it('does not send again when the approval is resubmitted', async () => {
      mocks.rows = [{ id: ID, email: 'rep@example.com', approved_at: '2026-12-01' }];
      await expect(approveAccessAction(f({ id: ID }))).rejects.toThrow('done=approved');
      expect(mocks.send).not.toHaveBeenCalled();
    });

    it('does not send on revoke', async () => {
      await expect(revokeAccessAction(f({ id: ID }))).rejects.toThrow('done=revoked');
      expect(mocks.send).not.toHaveBeenCalled();
    });

    it('sends on invite, for an existing and a new email', async () => {
      await expect(inviteAccessAction(f({ name: 'R', email: 'rep@example.com' }))).rejects.toThrow(
        'done=invited',
      );
      mocks.rows = [];
      await expect(inviteAccessAction(f({ name: 'N', email: 'new@example.com' }))).rejects.toThrow(
        'done=invited',
      );
      expect(mocks.send).toHaveBeenCalledTimes(2);
      expect(mocks.send.mock.calls[1]![0]).toMatchObject({ to: 'new@example.com' });
    });

    it('records email_skipped when email is not configured, and still approves', async () => {
      mocks.configured = false;
      await expect(approveAccessAction(f({ id: ID }))).rejects.toThrow('done=approved');
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.audit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'email_skipped' }),
      );
    });

    it('invite says the email was not sent when email is not configured', async () => {
      mocks.configured = false;
      await expect(inviteAccessAction(f({ name: 'R', email: 'rep@example.com' }))).rejects.toThrow(
        'done=invited_no_email',
      );
    });

    it('records email_failed when sending throws, and still approves', async () => {
      mocks.send.mockRejectedValue(new Error('resend down'));
      await expect(approveAccessAction(f({ id: ID }))).rejects.toThrow('done=approved');
      expect(mocks.audit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'approve_access' }),
      );
      expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'email_failed' }));
    });

    it('still redirects to success when the audit write for the email note throws', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mocks.configured = false;
      mocks.audit.mockImplementation(async ({ action }: { action: string }) => {
        if (action === 'email_skipped') throw new Error('audit down');
      });
      await expect(approveAccessAction(f({ id: ID }))).rejects.toThrow('done=approved');
      mocks.send.mockRejectedValue(new Error('resend down'));
      mocks.configured = true;
      mocks.audit.mockImplementation(async ({ action }: { action: string }) => {
        if (action === 'email_failed') throw new Error('audit down');
      });
      mocks.rows = [{ id: ID, email: 'rep@example.com' }];
      await expect(approveAccessAction(f({ id: ID }))).rejects.toThrow('done=approved');
    });
  });
});
