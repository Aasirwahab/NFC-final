'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireStaff } from '@/lib/auth/staff';
import { serviceClient } from '@/lib/db/service';
import { audit } from '@/lib/ops/audit';
import { env } from '@/lib/env';
import { accessApprovedEmail } from '@/lib/email/access-approved';
import { emailConfigured, sendEmail } from '@/lib/email/mailer';
import { inviteByEmail, inviteSchema, setApproval } from '@/lib/ops/access';

/**
 * Early access decisions. Each action re-checks the staff gate itself (a server
 * action is a public POST endpoint) and leaves a staff_audit_log row.
 */

/**
 * Tells the person they are in. Fails safe: the approval is already saved, so an
 * unconfigured or failing mailer is recorded in the audit log and never thrown.
 */
/** An audit note about the email must never undo or hide a saved approval. */
async function auditEmail(actor: string, action: string, requestId: string): Promise<void> {
  try {
    await audit({ actor, action, meta: { requestId } });
  } catch (e) {
    console.error(JSON.stringify({ event: 'audit_failed', action, error: String(e) }));
  }
}

async function notifyApproved(actor: string, requestId: string, to: string): Promise<boolean> {
  if (!emailConfigured()) {
    await auditEmail(actor, 'email_skipped', requestId);
    return false;
  }
  try {
    const email = accessApprovedEmail({
      signUpUrl: new URL('/sign-up', env.NEXT_PUBLIC_APP_URL).toString(),
    });
    const result = await sendEmail({
      ...email,
      to,
      idempotencyKey: `access-approved-${requestId}`,
    });
    if (result === 'skipped') {
      await auditEmail(actor, 'email_skipped', requestId);
      return false;
    }
    return true;
  } catch (e) {
    console.error(JSON.stringify({ event: 'access_email_failed', requestId, error: String(e) }));
    await auditEmail(actor, 'email_failed', requestId);
    return false;
  }
}

const idSchema = z.object({ id: z.uuid() });

async function decide(formData: FormData, approve: boolean): Promise<void> {
  const staff = await requireStaff();
  const parsed = idSchema.safeParse({ id: formData.get('id') });
  if (!parsed.success) redirect('/ops/access?error=invalid');

  const result = await setApproval(serviceClient(), parsed.data.id, approve, staff.email);
  if (!result) redirect('/ops/access?error=not_found');

  await audit({
    actor: staff.email,
    action: approve ? 'approve_access' : 'revoke_access',
    meta: { requestId: parsed.data.id },
  });
  // Only a real change emails: a resubmitted approval must not send twice.
  if (approve && result.changed) await notifyApproved(staff.email, result.id, result.email);
  revalidatePath('/ops/access');
  redirect(`/ops/access?done=${approve ? 'approved' : 'revoked'}`);
}

export async function approveAccessAction(formData: FormData): Promise<void> {
  await decide(formData, true);
}

export async function revokeAccessAction(formData: FormData): Promise<void> {
  await decide(formData, false);
}

export async function inviteAccessAction(formData: FormData): Promise<void> {
  const staff = await requireStaff();
  const parsed = inviteSchema.safeParse({
    name: formData.get('name'),
    email: formData.get('email'),
  });
  if (!parsed.success) redirect('/ops/access?error=invalid');

  let invited: Awaited<ReturnType<typeof inviteByEmail>>;
  try {
    invited = await inviteByEmail(serviceClient(), parsed.data, staff.email);
  } catch (e) {
    console.error(JSON.stringify({ event: 'invite_failed', error: String(e) }));
    redirect('/ops/access?error=failed');
  }

  await audit({ actor: staff.email, action: 'invite_access', meta: { requestId: invited.id } });
  // Say so when the email did not go: the person must be told another way.
  const emailed = invited.changed
    ? await notifyApproved(staff.email, invited.id, invited.email)
    : true;
  revalidatePath('/ops/access');
  redirect(`/ops/access?done=${emailed ? 'invited' : 'invited_no_email'}`);
}
