import 'server-only';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { summarySchema } from './types';

export async function crmConnection(userId: string) {
  if (!env.CRM_ENABLED) return null;
  const { data, error } = await serviceClient()
    .from('crm_connections')
    .select('status')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error('crm connection read failed');
  return data;
}

export async function crmSummary(userId: string, sessionId?: string) {
  if (!env.CRM_ENABLED) return null;
  const { data, error } = await serviceClient().rpc('crm_summary', {
    p_user_id: userId,
    ...(sessionId ? { p_session_id: sessionId } : {}),
  });
  const parsed = summarySchema.safeParse(data);
  if (error || !parsed.success) throw new Error('crm summary read failed');
  return parsed.data;
}

export async function stageCrm() {
  const { error } = await serviceClient().rpc('crm_stage');
  if (error) throw new Error('crm queue failed');
}
