import 'server-only';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import type { Job } from '@/lib/jobs/types';
import type { Row } from '@/lib/db/types';
import { companyDomain, matchedEmail, nameKey } from './match';
import { createEmailFinderHandler, FINDER_CACHE_MS, findWithAnymail } from './finder';

export const emailFinderOn = () => env.EMAIL_FINDER_ENABLED && Boolean(env.ANYMAIL_FINDER_API_KEY);

type FinderSession = Pick<
  Row<'sessions'>,
  'id' | 'details_revision' | 'prospect_name' | 'prospect_website'
>;

export async function enqueueEmailFinder(
  userId: string,
  session: FinderSession,
  requireProfile = false,
) {
  if (!emailFinderOn()) return false;
  const name = nameKey(session.prospect_name);
  const domain = companyDomain(session.prospect_website);
  if (!name || !domain || !session.prospect_name || !session.prospect_website) return false;
  const { data, error } = await serviceClient().rpc('enqueue_email_finder', {
    p_session_id: session.id,
    p_user_id: userId,
    p_revision: session.details_revision,
    p_name: session.prospect_name,
    p_website: session.prospect_website,
    p_name_key: name,
    p_domain: domain,
    p_require_profile: requireProfile,
  });
  if (error) throw new Error('Could not queue work email lookup');
  return data;
}

export function productionEmailFinder(job: Job, key: string) {
  const db = serviceClient();
  const scope = {
    p_session_id: job.session_id!,
    p_user_id: job.user_id,
    p_job_id: job.id,
    p_attempt: job.attempts,
  };
  return createEmailFinderHandler({
    async load() {
      const { data, error } = await db
        .from('lead_email_finder')
        .select('name_key, domain')
        .eq('session_id', scope.p_session_id)
        .eq('user_id', job.user_id)
        .eq('job_id', job.id)
        .eq('status', 'queued')
        .maybeSingle();
      if (error) throw new Error('Could not read finder job');
      return data?.name_key && data.domain && companyDomain(data.domain) === data.domain
        ? { name: data.name_key, domain: data.domain }
        : null;
    },
    async cached({ name, domain }) {
      const suppression = await db.rpc('email_finder_suppressed', {
        p_user_id: job.user_id,
        p_name_key: name,
        p_domain: domain,
      });
      if (suppression.error) throw new Error('Could not check finder suppression');
      if (suppression.data) return 'suppressed';
      const { data, error } = await db
        .from('lead_email_finder')
        .select('email, checked_at, status')
        .eq('user_id', job.user_id)
        .eq('name_key', name)
        .eq('domain', domain)
        .in('status', ['found', 'accepted', 'none'])
        .gte('checked_at', new Date(Date.now() - FINDER_CACHE_MS).toISOString())
        .order('checked_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error('Could not read finder cache');
      if (!data?.checked_at) return null;
      const email = matchedEmail(data.email, name, domain);
      return email || data.status === 'none' ? { email, checkedAt: data.checked_at } : null;
    },
    async reserve() {
      const { data, error } = await db.rpc('reserve_email_finder', scope);
      if (error) throw new Error('Could not reserve finder allowance');
      return data;
    },
    find: (name, domain) => findWithAnymail(key, name, domain),
    async finish({ email, checkedAt }) {
      const { error } = await db.rpc('finish_email_finder', {
        ...scope,
        p_email: email,
        p_checked_at: checkedAt,
      });
      if (error) throw new Error('Could not save finder result');
    },
  });
}
