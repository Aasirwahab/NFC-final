import 'server-only';
import { cache } from 'react';
import { env } from '@/lib/env';
import { serviceClient } from '@/lib/db/service';
import { isStaffEmail } from './staff-check';

export { ACCESS_REQUEST_PATH, AWAITING_APPROVAL_PATH, INVITE_ONLY_MESSAGE } from './access-copy';

/**
 * Invitation-only early access.
 *
 * Someone may use the rep app when their email is on the STAFF_EMAILS list or
 * has an approved row in early_access_requests. Both the sign-up action and
 * every signed-in rep route ask the same question, because anyone holding the
 * public anon key can call Supabase Auth directly and skip the sign-up form.
 */

const normalise = (email: string) => email.trim().toLowerCase();

/** Null means the approval lookup was unavailable. */
type Approval = boolean | null;
type Lookup = (email: string) => Promise<Approval>;

/**
 * The pure rule: staff first (no query), then the approval lookup. Fails closed
 * on an empty address.
 */
export async function mayUseApp(
  email: string | null | undefined,
  staffEmails: readonly string[],
  isApproved: Lookup,
): Promise<Approval> {
  if (!email?.trim()) return false;
  if (isStaffEmail(email, staffEmails)) return true;
  return isApproved(normalise(email));
}

/** One indexed read on the unique email column. */
async function isApprovedInDb(email: string): Promise<Approval> {
  const { data, error } = await serviceClient()
    .from('early_access_requests')
    .select('approved_at')
    .eq('email', email)
    .maybeSingle();
  if (error) {
    console.error(JSON.stringify({ event: 'approval_lookup_failed', code: error.code }));
    return null;
  }
  return Boolean(data?.approved_at);
}

/** For sign-up, where there is no render to share the answer with. */
export const emailMayUseApp = (email: string | null | undefined) =>
  mayUseApp(email, env.STAFF_EMAILS, isApprovedInDb);

/** For a signed-in rep: asked once per render, however many places need it. */
export const repMayUseApp = cache((email: string) => emailMayUseApp(email));
