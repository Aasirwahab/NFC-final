'use server';

import { revalidatePath } from 'next/cache';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { requireRep } from '@/lib/db/server';
import { cancelInvite, getTeam, inviteToTeam, removeFromTeam, TeamError } from '@/lib/db/team';
import { emailConfigured, sendEmail } from '@/lib/email/mailer';
import { teamInviteEmail } from '@/lib/email/team-invite';
import { env } from '@/lib/env';

/** The caller comes from the session; the database checks their team and role for every change. */

export type InviteState = {
  error?: string;
  email?: string;
  /** Shown once, only when no email went out. */
  link?: string;
  sentTo?: string;
};

const inviteSchema = z.object({
  email: z.email().trim().toLowerCase().max(254),
  role: z.enum(['rep', 'manager']),
});

const INVITE_ERRORS: Partial<Record<TeamError['code'], string>> = {
  already_member: 'They are already on your team.',
  invalid_email: 'Enter their work email.',
  invite_limit: 'Daily invite limit reached. Try again tomorrow.',
  team_forbidden: 'Only a manager can invite people.',
};

export async function sendInvite(_previous: InviteState, form: FormData): Promise<InviteState> {
  if (!env.TEAMS_ENABLED) notFound();
  const rep = await requireRep();
  const typed = String(form.get('email') ?? '').trim();
  const parsed = inviteSchema.safeParse({ email: typed, role: form.get('role') });
  if (!parsed.success) return { error: 'Enter their work email.', email: typed };
  const { email, role } = parsed.data;

  let team: Awaited<ReturnType<typeof getTeam>>;
  let invite: Awaited<ReturnType<typeof inviteToTeam>>;
  try {
    team = await getTeam(rep.userId);
    invite = await inviteToTeam(rep.userId, email, role);
  } catch (error) {
    if (error instanceof TeamError && INVITE_ERRORS[error.code])
      return { error: INVITE_ERRORS[error.code], email: typed };
    console.error(JSON.stringify({ event: 'team_invite_failed', error: String(error) }));
    return { error: "Couldn't send. Try again.", email: typed };
  }
  revalidatePath('/settings/team');

  const link = new URL(`/join/${invite.token}`, env.NEXT_PUBLIC_APP_URL).toString();
  if (!emailConfigured()) return { link, sentTo: email };
  try {
    const result = await sendEmail({
      ...teamInviteEmail({ team: team?.name ?? 'your team', url: link }),
      to: email,
      idempotencyKey: `team-invite-${invite.id}`,
    });
    return result === 'sent' ? { sentTo: email } : { link, sentTo: email };
  } catch (error) {
    // The invite is saved, so the manager can still pass the link on.
    console.error(JSON.stringify({ event: 'team_invite_email_failed', error: String(error) }));
    return { link, sentTo: email };
  }
}

const idOf = (form: FormData) => z.uuid().safeParse(form.get('id')).data;

export async function cancelInviteAction(form: FormData) {
  if (!env.TEAMS_ENABLED) notFound();
  const rep = await requireRep();
  const id = idOf(form);
  if (id) await cancelInvite(rep.userId, id);
  revalidatePath('/settings/team');
}

export async function removeMemberAction(form: FormData) {
  if (!env.TEAMS_ENABLED) notFound();
  const rep = await requireRep();
  const id = idOf(form);
  if (!id) redirect('/settings/team');
  let result = '';
  try {
    await removeFromTeam(rep.userId, id);
  } catch (error) {
    if (!(error instanceof TeamError))
      console.error(JSON.stringify({ event: 'team_remove_failed', error: String(error) }));
    result =
      error instanceof TeamError && error.code === 'last_manager' ? 'last_manager' : 'failed';
  }
  revalidatePath('/', 'layout');
  if (result) redirect(`/settings/team?error=${result}`);
  redirect(id === rep.userId ? '/settings' : '/settings/team');
}
