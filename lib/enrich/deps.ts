import 'server-only';
import { modelFor } from '@/lib/ai/models';
import { alert } from '@/lib/alert';
import { env } from '@/lib/env';
import type { Json } from '@/lib/db/types';
import { serviceClient } from '@/lib/db/service';
import { safeFetch } from '@/lib/http/safe-fetch';
import type { CommitOutcome, EnrichDeps, RejectOutcome } from './pipeline';
import { createModelSemaphore, redisResearchCache } from './redis';
import { personFactsFor } from './person/store';
import { searchClient } from '@/lib/search/server';
import { findCompanySite } from '@/lib/lookup/company';
import { decisionClient } from '@/lib/decisions/server';
import { spendDailyBudget } from '@/lib/security/budget';

/**
 * Production wiring for the pipeline: Supabase for the session, safeFetch for
 * the web, Redis for the cache and the semaphore, the AI Gateway for models.
 *
 * Built per job rather than once per process, so models are resolved against
 * the current configuration and nothing accumulates across jobs in a
 * long-lived instance.
 */
export function productionEnrichDeps(): EnrichDeps {
  const db = serviceClient();

  return {
    async loadSnapshot(sessionId) {
      const { data, error } = await db.rpc('enrichment_snapshot', { p_session_id: sessionId });
      if (error) throw new Error(`enrichment_snapshot failed: ${error.message}`);
      return data ?? null;
    },

    async commit({ sessionId, research, pitch, model, prompt, revision }) {
      const { data, error } = await db.rpc('complete_enrichment', {
        p_session_id: sessionId,
        p_research: { ...research, plan_details_revision: revision } as unknown as Json,
        p_pitch: pitch,
        p_model: model,
        p_revision: revision,
        p_prompt: prompt,
      });
      if (error) throw new Error(`complete_enrichment failed: ${error.message}`);
      return data as CommitOutcome;
    },

    async reject({ sessionId, research, reason, revision }) {
      const { data, error } = await db.rpc('reject_enrichment', {
        p_session_id: sessionId,
        p_research: { ...research, plan_details_revision: revision } as unknown as Json,
        p_reason: reason,
        p_revision: revision,
      });
      if (error) throw new Error(`reject_enrichment failed: ${error.message}`);
      return data as RejectOutcome;
    },

    fetchPage: (url) => safeFetch(url),
    websiteSearch: env.RESEARCH_WEB_SEARCH_ENABLED
      ? async (name, userId) => {
          const search = searchClient();
          if (!search || (await spendDailyBudget(userId, 'lookups'))) return null;
          return (
            await findCompanySite({
              search,
              decision: decisionClient(),
              likelyMin: env.DECISION_LIKELY_MIN,
              name,
              includeSourceUrl: true,
            })
          ).candidates.slice(0, 3);
        }
      : undefined,
    cache: redisResearchCache,
    semaphore: createModelSemaphore(),
    researchModel: modelFor('research'),
    pitchModel: modelFor('pitch'),
    // v14 has no plan step; the same model slot (MODEL_PLAN) reads its note a second time.
    planModel: env.PLAN_PITCH_ENABLED || env.PITCH_V14_ENABLED ? modelFor('plan') : undefined,
    pitchV14: env.PITCH_V14_ENABLED,
    pitchV13: env.PITCH_V13_ENABLED,
    pitchSweetSpot: env.PITCH_SWEET_SPOT_ENABLED,
    v13Cap: {
      perLead: env.PITCH_V13_MAX_CALLS_PER_LEAD,
      perAccountDay: env.PITCH_V13_MAX_CALLS_PER_ACCOUNT_DAY,
    },
    alert,
    personFacts: personFactsFor,
    log: (event, details) => console.log(JSON.stringify({ event, ...details })),
  };
}
