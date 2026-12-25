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

/** One indexed read on the unique email column; with teams on, being on a team counts too. */
async function isApprovedInDb(email: string, invited: boolean): Promise<Approval> {
  const { data, error } = await serviceClient()
    .from('early_access_requests')
    .select('approved_at')
    .eq('email', email)
    .maybeSingle();
  if (error) {
    console.error(JSON.stringify({ event: 'approval_lookup_failed', code: error.code }));
    return null;
  }
  if (data?.approved_at) return true;
  return env.TEAMS_ENABLED ? isOnTeam(email, invited) : false;
}

/** `invited`: a live team invite is enough. It lets someone create the account that accepts it. */
async function isOnTeam(email: string, invited: boolean): Promise<Approval> {
  const { data, error } = await serviceClient().rpc('team_email_allowed', {
    p_email: email,
    p_invited: invited,
  });
  if (error) {
    console.error(JSON.stringify({ event: 'team_approval_lookup_failed', code: error.code }));
    return null;
  }
  return data === true;
}

/** For sign-up, where there is no render to share the answer with. */
export const emailMayUseApp = (email: string | null | undefined) =>
  mayUseApp(email, env.STAFF_EMAILS, (address) => isApprovedInDb(address, true));

/** For a signed-in rep: asked once per render, however many places need it. */
export const repMayUseApp = cache((email: string) =>
  mayUseApp(email, env.STAFF_EMAILS, (address) => isApprovedInDb(address, false)),
);
