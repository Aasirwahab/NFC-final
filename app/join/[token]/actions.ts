'use server';

import { revalidatePath } from 'next/cache';
import { notFound, redirect } from 'next/navigation';
import { getRep } from '@/lib/db/server';
import { isToken, joinTeam, TeamError } from '@/lib/db/team';
import { env } from '@/lib/env';

export type JoinState = { error?: string };

/** The token is the only thing taken from the form; who is joining comes from the session. */
export async function acceptInvite(_previous: JoinState, form: FormData): Promise<JoinState> {
  if (!env.TEAMS_ENABLED) notFound();
  const token = form.get('token');
  if (!isToken(token)) return { error: 'This invite no longer works.' };
  const rep = await getRep();
  if (!rep) redirect(`/sign-in?next=/join/${token}`);
  try {
    await joinTeam(rep.userId, token);
  } catch (error) {
    if (error instanceof TeamError)
      return {
        error:
          error.code === 'already_in_team'
            ? 'You are already on a team. Leave it first.'
            : error.code === 'team_full'
              ? 'This team is full. Ask your manager.'
              : 'This invite no longer works. Ask for a new one.',
      };
    console.error(JSON.stringify({ event: 'team_join_failed', error: String(error) }));
    return { error: "Couldn't join. Try again." };
  }
  revalidatePath('/', 'layout');
  redirect('/settings/team');
}
