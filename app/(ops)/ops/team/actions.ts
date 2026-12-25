'use server';

import { revalidatePath } from 'next/cache';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { requireStaff } from '@/lib/auth/staff';
import { createTeam, switchTeam, TeamError } from '@/lib/db/team';
import { env } from '@/lib/env';
import { audit } from '@/lib/ops/audit';

/** Staff only: the database functions behind these trust this check. */

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().trim().toLowerCase().max(254),
});

export async function createTeamAction(form: FormData) {
  const staff = await requireStaff();
  if (!env.TEAMS_ENABLED) notFound();
  const parsed = createSchema.safeParse({ name: form.get('name'), email: form.get('email') });
  if (!parsed.success) redirect('/ops/team?result=invalid');
  let result = 'created';
  try {
    const teamId = await createTeam(parsed.data.name, parsed.data.email);
    await audit({ actor: staff.email, action: 'team_create', meta: { teamId } });
  } catch (error) {
    result = error instanceof TeamError ? error.code : 'failed';
    if (result === 'failed')
      console.error(JSON.stringify({ event: 'team_create_failed', error: String(error) }));
  }
  revalidatePath('/ops/team');
  redirect(`/ops/team?result=${result}`);
}

export async function switchTeamAction(form: FormData) {
  const staff = await requireStaff();
  if (!env.TEAMS_ENABLED) notFound();
  const id = z.uuid().safeParse(form.get('id')).data;
  if (!id) redirect('/ops/team?result=invalid');
  const on = form.get('on') === 'true';
  if (await switchTeam(id, on))
    await audit({
      actor: staff.email,
      action: on ? 'team_on' : 'team_off',
      meta: { teamId: id },
    });
  revalidatePath('/ops/team');
  redirect('/ops/team');
}
