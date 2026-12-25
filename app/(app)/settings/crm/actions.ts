'use server';

import { notFound, redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { decryptTokens } from '@/lib/crm/crypto';
import { crmProvider, crmReady } from '@/lib/crm/runtime';

const generationSchema = z.uuid();

export async function sendEarlier(data: FormData) {
  if (!crmReady()) notFound();
  const rep = await requireRep();
  const generation = generationSchema.safeParse(data.get('generation'));
  if (!generation.success) redirect('/settings/crm');
  const { error } = await serviceClient().rpc('crm_stage', {
    p_user_id: rep.userId,
    p_generation: generation.data,
  });
  redirect('/settings/crm?hubspot=' + (error ? 'failed' : 'queued'));
}

export async function disconnect(data: FormData) {
  if (!env.CRM_ENABLED) notFound();
  const rep = await requireRep();
  const generation = generationSchema.safeParse(data.get('generation'));
  if (!generation.success) redirect('/settings/crm');
  const { data: old, error } = await serviceClient().rpc('crm_disconnect', {
    p_user_id: rep.userId,
    p_generation: generation.data,
  });
  if (error) redirect('/settings/crm?hubspot=failed');
  if (!old?.user_id) redirect('/settings/crm');

  const provider = crmProvider();
  const secret = env.CRM_SECRET_KEY;
  const tokens = secret && decryptTokens(secret, rep.userId, old.account_id, old.token_cipher);
  if (!provider || !tokens) redirect('/settings/crm?hubspot=revoke_failed');
  try {
    await provider.revoke(tokens);
  } catch {
    redirect('/settings/crm?hubspot=revoke_failed');
  }
  redirect('/settings/crm?hubspot=disconnected');
}

export async function saveCrmDetails(id: string, data: FormData) {
  if (!env.CRM_ENABLED) notFound();
  const rep = await requireRep();
  const parsed = z
    .object({ id: z.uuid(), title: z.string().trim().max(120), next: z.string().trim().max(500) })
    .safeParse({ id, title: data.get('title'), next: data.get('next') });
  if (!parsed.success) notFound();
  const { error, data: saved } = await serviceClient().rpc('crm_save_details', {
    p_user_id: rep.userId,
    p_session_id: parsed.data.id,
    p_title: parsed.data.title,
    p_next_step: parsed.data.next,
  });
  if (error) throw new Error('Could not save HubSpot details');
  if (!saved) notFound();
  revalidatePath('/sessions/' + id + '/edit');
}

export async function retryCrm(id: string) {
  if (!crmReady() || !z.uuid().safeParse(id).success) notFound();
  const rep = await requireRep();
  const { error } = await serviceClient().rpc('crm_retry', {
    p_user_id: rep.userId,
    p_session_id: id,
  });
  if (error) throw new Error('Could not retry HubSpot sync');
  revalidatePath('/sessions/' + id + '/edit');
  revalidatePath('/settings/crm');
}
