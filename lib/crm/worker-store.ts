import 'server-only';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import type { Job } from '@/lib/jobs/types';
import { encryptTokens } from './crypto';
import { crmProvider } from './runtime';
import { workSchema } from './types';
import { createCrmHandler, type CrmWorkerStore } from './worker';

export function crmWorkerStore(job: Job, secret: string): CrmWorkerStore | null {
  const generation =
    job.payload && typeof job.payload === 'object' && !Array.isArray(job.payload)
      ? job.payload.generation
      : null;
  if (typeof generation !== 'string' || !job.locked_by || !job.user_id) return null;
  const userId = job.user_id;
  const db = serviceClient();
  const args = { p_job_id: job.id, p_worker: job.locked_by, p_generation: generation };
  return {
    async read() {
      const { data, error } = await db.rpc('crm_fence', args);
      if (error) throw new Error('crm job read failed');
      if (!data) return null;
      const parsed = workSchema.safeParse(data);
      if (!parsed.success) throw new Error('crm job data invalid');
      return parsed.data;
    },
    async progress(version, change) {
      const { data, error } = await db.rpc('crm_progress', {
        ...args,
        p_version: version,
        p_change: change,
      });
      if (error) throw new Error('crm job save failed');
      return data === true;
    },
    async refresh(cipher, refresh) {
      const lease = new Date(Date.now() + 20_000).toISOString();
      const owned = () =>
        db
          .from('crm_connections')
          .update({ refresh_until: null })
          .eq('user_id', userId)
          .eq('generation', generation)
          .eq('token_cipher', cipher)
          .eq('refresh_until', lease);
      const { data, error } = await db
        .from('crm_connections')
        .update({ refresh_until: lease })
        .eq('user_id', userId)
        .eq('generation', generation)
        .eq('token_cipher', cipher)
        .eq('status', 'connected')
        .or('refresh_until.is.null,refresh_until.lt.' + new Date().toISOString())
        .select('generation')
        .maybeSingle();
      if (error) throw new Error('crm refresh lease failed');
      if (!data) return null;
      try {
        const tokens = await refresh();
        const saved = await db
          .from('crm_connections')
          .update({ refresh_until: null, token_cipher: encryptTokens(secret, userId, tokens) })
          .eq('user_id', userId)
          .eq('generation', generation)
          .eq('token_cipher', cipher)
          .eq('refresh_until', lease)
          .eq('status', 'connected')
          .select('generation')
          .maybeSingle();
        if (saved.error) throw new Error('crm refreshed token save failed');
        return saved.data ? tokens : null;
      } finally {
        await owned();
      }
    },
    async reconnect(cipher) {
      const { error } = await db
        .from('crm_connections')
        .update({ status: 'reconnect' })
        .eq('user_id', userId)
        .eq('generation', generation)
        .eq('token_cipher', cipher);
      if (error) throw new Error('crm reconnect flag failed');
    },
  };
}

export const runCrm: ReturnType<typeof createCrmHandler> = async (context) => {
  const provider = crmProvider();
  const secret = env.CRM_SECRET_KEY;
  if (provider && secret)
    await createCrmHandler({ provider, secret, store: (job) => crmWorkerStore(job, secret) })(
      context,
    );
};
