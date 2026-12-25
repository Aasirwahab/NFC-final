'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
/** Done with the practice person, or never wanted them. One word changes; there is no one to delete. */
export async function closePracticeAction(form: FormData): Promise<void> {
  const rep = await requireRep();
  if (!env.ONBOARDING_ENABLED) redirect('/dashboard');
  const practice = form.get('practice') === 'done' ? 'done' : 'removed';
  const { error } = await serviceClient()
    .from('rep_setup')
    .update({ practice })
    .eq('user_id', rep.userId)
    .not('finished_at', 'is', null)
    .eq('practice', 'ready');
  if (error) throw new Error(`practice update failed: ${error.message}`);
  revalidatePath('/dashboard');
  redirect('/dashboard');
}

export async function practiceStep(stage: 'practice' | 'follow-up' | 'done') {
  const { userId } = await requireRep();
  if (!env.ONBOARDING_ENABLED || !['practice', 'follow-up', 'done'].includes(stage))
    redirect('/dashboard');
  const { error } = await serviceClient()
    .from('rep_setup')
    .update(stage === 'done' ? { practice: 'done', welcome_stage: null } : { welcome_stage: stage })
    .eq('user_id', userId)
    .not('finished_at', 'is', null)
    .eq('practice', 'ready');
  if (error) throw new Error('Could not save practice.');
  if (stage !== 'done')
    redirect(stage === 'practice' ? '/welcome/practice' : '/welcome/practice?step=follow-up');
  revalidatePath('/dashboard');
}
