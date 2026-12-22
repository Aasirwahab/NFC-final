import 'server-only';
import { createGateway, type LanguageModel } from 'ai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { env } from '@/lib/env';
import { reportAiProviderFailure } from './provider-alert';
import { mockChatModel, mockPitchModel, mockResearchModel } from './mock';
import {
  modelSettings,
  openRouterReasoning,
  scanFallbackSettings,
  type ModelJob,
} from './registry';

export type ResolvedModel = ReturnType<typeof modelSettings> & { model: LanguageModel };

/** Capture only provider status metadata; model inputs and provider error bodies stay private. */
function withProviderAlerts(model: LanguageModel, id: string): LanguageModel {
  const target = model as Exclude<LanguageModel, string>;
  return new Proxy(target, {
    get(target, property, receiver) {
      const method = Reflect.get(target, property, receiver);
      if ((property !== 'doGenerate' && property !== 'doStream') || typeof method !== 'function') {
        return method;
      }
      return async (...args: unknown[]) => {
        try {
          return await method.apply(target, args);
        } catch (error) {
          const options = args[0] as { abortSignal?: AbortSignal } | undefined;
          if (!options?.abortSignal?.aborted) reportAiProviderFailure(error, id);
          throw error;
        }
      };
    },
  }) as LanguageModel;
}

/**
 * Every call here goes through the AI SDK. The model registry keeps model IDs
 * and job settings in one place (§14.3: "swap providers in one config file").
 * The Vercel AI Gateway routes those IDs to model providers and is a
 * sub-processor in its own right: it belongs on the §23 list alongside the
 * provider it routes to.
 */
const openRouter =
  env.MODEL_API_KEY && env.MODEL_PROVIDER === 'openrouter'
    ? createOpenRouter({
        apiKey: env.MODEL_API_KEY,
        // Prompts hold prospect and business text: route only to endpoints that keep
        // nothing and train on nothing. If no such endpoint serves the model, the
        // call fails, and the pipeline falls back to the template rather than
        // sending the text anywhere less private.
        extraBody: { provider: { zdr: true, data_collection: 'deny' } },
      })
    : null;
const gateway =
  env.MODEL_API_KEY && !openRouter ? createGateway({ apiKey: env.MODEL_API_KEY }) : null;

export function modelFor(job: Exclude<ModelJob, 'scan' | 'decision'>): ResolvedModel {
  const settings = modelSettings(job);
  if (settings.id === 'mock') {
    const mock =
      job === 'pitch'
        ? mockPitchModel()
        : job === 'research'
          ? mockResearchModel()
          : mockChatModel();
    return { ...settings, model: mock };
  }
  return liveModel(settings);
}

function liveModel(settings: ReturnType<typeof modelSettings>): ResolvedModel {
  const { id, thinking, version } = settings;
  const reasoning = openRouterReasoning(thinking);
  const model = openRouter ? openRouter(id, reasoning ? { reasoning } : undefined) : gateway?.(id);
  if (!model) {
    // The schema requires a key for live models.
    throw new Error(`MODEL_API_KEY is required to use model "${id}"`);
  }
  return { ...settings, model: withProviderAlerts(model, version) };
}

/** True when the pitch would be written by the offline mock rather than a real model. */
export function pitchUsesMock(): boolean {
  return modelSettings('pitch').id === 'mock';
}

/**
 * True when no pitch will ever be written: production with the offline mock. The enrich
 * handler is not registered then (lib/jobs/handlers.ts), so nothing may queue an enrich
 * job: it would never be claimed and the prospect's page would wait on it for good.
 */
export function enrichmentDisabled(): boolean {
  return env.VERCEL_ENV === 'production' && pitchUsesMock();
}

/** True when this chat-derived job uses the offline mock. */
export function chatUsesMock(job: 'chat' | 'note' | 'plan' | 'rewrite' = 'chat'): boolean {
  return modelSettings(job).id === 'mock';
}

/** The requested card-reading model, or null when it is not configured. */
export function visionModel(which: 'primary' | 'fallback' = 'primary'): ResolvedModel | null {
  const settings = which === 'primary' ? modelSettings('scan') : scanFallbackSettings();
  if (!settings || settings.id === 'mock' || (!gateway && !openRouter)) return null;
  return liveModel(settings);
}
