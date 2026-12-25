import 'server-only';
import { env } from '@/lib/env';
import { callFixedApi, FixedApiError } from '@/lib/http/fixed-api';
import { reportAiProviderFailure } from '@/lib/ai/provider-alert';
import { modelSettings, modelVersion, openRouterReasoning } from '@/lib/ai/registry';
import { createDecisionClient, type DecisionClient } from './client';

/**
 * OpenRouter's decisions endpoint, with zero-retention routing and at most two
 * attempts of 2.5 s each. Every caller treats null as "no opinion".
 */
let cached: DecisionClient | null | undefined;

export function decisionClient(): DecisionClient | null {
  if (cached !== undefined) return cached;

  if (
    !(env.DECISION_ENABLED ?? env.JEV_ENABLED) ||
    env.MODEL_PROVIDER !== 'openrouter' ||
    !env.MODEL_API_KEY
  ) {
    cached = null;
    return cached;
  }

  const key = env.MODEL_API_KEY;
  const { id, thinking, version } = modelSettings('decision');
  if (id === 'mock') {
    cached = null;
    return cached;
  }
  const fallback = env.DECISION_MODEL_FALLBACK === 'mock' ? undefined : env.DECISION_MODEL_FALLBACK;
  const reasoning = openRouterReasoning(thinking);
  const post = async (body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> => {
    const request = (model: string) =>
      callFixedApi({
        url:
          env.DECISION_API === 'v1'
            ? 'https://openrouter.ai/api/v1/decisions'
            : 'https://openrouter.ai/api/alpha/decisions',
        headers: { authorization: `Bearer ${key}` },
        body: {
          ...body,
          model,
          provider: { zdr: true, data_collection: 'deny' },
          ...(reasoning ? { reasoning } : {}),
        },
        timeoutMs: 2_500,
        ...(signal ? { signal } : {}),
      });
    const log = (error: unknown) =>
      console.warn(
        JSON.stringify({
          event: 'jev_failed',
          reason: (error as { reason?: string } | null)?.reason ?? 'unknown',
          status: (error as { status?: number } | null)?.status ?? null,
        }),
      );
    try {
      return await request(id);
    } catch (first) {
      if (signal?.aborted) throw first;
      const status = (first as { status?: number } | null)?.status;
      const retryable =
        status === 429 ||
        (status !== undefined && status >= 500 && status < 600) ||
        (first instanceof FixedApiError &&
          (first.reason === 'network' || first.reason === 'timeout')) ||
        // A response can also time out or lose its connection while its body is read.
        (first instanceof Error &&
          ['TimeoutError', 'AbortError', 'TypeError'].includes(first.name));
      // Keep the legacy same-model retry when no fallback is configured.
      const retry = fallback ? retryable : status === undefined || status >= 500 || status === 429;
      if ((fallback && retry) || status === 401 || status === 402 || status === 403) {
        reportAiProviderFailure(first, version, 'openrouter');
      }
      if (fallback || !retry) log(first);
      if (!retry) throw first;
      const retryModel = fallback ?? id;
      try {
        return await request(retryModel);
      } catch (second) {
        if (signal?.aborted) throw second;
        reportAiProviderFailure(second, modelVersion(retryModel, thinking), 'openrouter');
        log(second);
        throw second;
      }
    }
  };

  cached = createDecisionClient(post, { model: id });
  return cached;
}
