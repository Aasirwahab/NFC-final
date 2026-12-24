'use server';
import { createHash, randomBytes } from 'node:crypto';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { getSetup, saveSetup } from '@/lib/rep/onboarding-store';
import { checkFacts, websiteFacts, type Facts } from '@/lib/rep/setup-ai';
import { checkRateLimit } from '@/lib/security/rate-limit';
import { startReading } from '../settings/site-reading';

export async function beginReading(url: string, owner: string) {
  const { userId } = await requireRep();
  if (owner !== userId) throw new Error('Account changed');
  if (
    !env.ONBOARDING_ENABLED ||
    typeof url !== 'string' ||
    !checkFacts({ website: url }).accepted.website
  )
    return { error: 'Check your website.' };
  if (!(await getSetup(userId)) && !(await saveSetup(userId, {}))) return { error: 'Try again.' };
  return startReading(userId, url);
}
export async function changeLink(owner: string, seed: Facts | null) {
  const { userId } = await requireRep();
  if (owner !== userId) throw new Error('Account changed');
  if (!env.ONBOARDING_ENABLED || !env.SETUP_AGENT_ENABLED) return null;
  if (seed && !(await checkRateLimit('profile', 'setup-link:' + userId)).allowed) return null;
  const token = seed ? randomBytes(32).toString('hex') : '';
  const { error } = await serviceClient().rpc('setup_link', {
    p_user_id: userId,
    p_hash: token ? createHash('sha256').update(token).digest('hex') : '',
    p_seed: checkFacts(seed ?? {}).accepted,
  });
  if (error) return null;
  return token ? new URL('/api/setup-agent/' + token, env.NEXT_PUBLIC_APP_URL).href : '';
}
export async function readDraft(owner: string) {
  const { userId } = await requireRep();
  if (owner !== userId) throw new Error('Account changed');
  if (!env.ONBOARDING_ENABLED) throw new Error('Unavailable');
  const [setup, { data, error }] = await Promise.all([
    getSetup(userId),
    serviceClient()
      .from('rep_setup')
      .select('agent_until,agent_draft,welcome_stage')
      .eq('user_id', userId)
      .maybeSingle(),
  ]);
  if (error) throw new Error('Unavailable');
  const site = setup?.site;
  return {
    finished: setup?.finished,
    stage: data?.welcome_stage,
    practice: setup?.practice,
    step: setup?.step,
    until: env.SETUP_AGENT_ENABLED ? data?.agent_until : null,
    active: Boolean(
      env.SETUP_AGENT_ENABLED && data?.agent_until && Date.parse(data.agent_until) > Date.now(),
    ),
    ai: checkFacts((data?.agent_draft ?? {}) as Facts).accepted,
    url: site?.url,
    status: site?.status,
    startedAt: site?.startedAt,
    website: websiteFacts(site?.drafts),
  };
}
