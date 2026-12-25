import 'server-only';
import type { OpenRouterChatSettings } from '@openrouter/ai-sdk-provider';
import { env } from '@/lib/env';

export type ModelJob =
  'scan' | 'note' | 'research' | 'plan' | 'pitch' | 'chat' | 'rewrite' | 'decision';
export type ModelThinking = typeof env.MODEL_CHAT_THINKING;

const registry = {
  scan: { id: env.MODEL_VISION ?? 'mock', thinking: env.MODEL_SCAN_THINKING },
  note: { id: env.MODEL_NOTE ?? env.MODEL_CHAT, thinking: env.MODEL_NOTE_THINKING },
  research: { id: env.MODEL_RESEARCH ?? env.MODEL_CHAT, thinking: env.MODEL_RESEARCH_THINKING },
  plan: { id: env.MODEL_PLAN ?? env.MODEL_CHAT, thinking: env.MODEL_PLAN_THINKING },
  pitch: { id: env.MODEL_PITCH, thinking: env.MODEL_PITCH_THINKING },
  chat: { id: env.MODEL_CHAT, thinking: env.MODEL_CHAT_THINKING },
  rewrite: { id: env.MODEL_REWRITE ?? env.MODEL_CHAT, thinking: env.MODEL_REWRITE_THINKING },
  decision: { id: env.DECISION_MODEL ?? env.JEV_MODEL, thinking: env.MODEL_DECISION_THINKING },
} satisfies Record<ModelJob, { id: string; thinking: ModelThinking }>;

export function modelSettings(job: ModelJob) {
  const { id, thinking = 'default' } = registry[job];
  return { id, thinking, version: modelVersion(id, thinking) };
}

export function scanFallbackSettings(): ReturnType<typeof modelSettings> | null {
  const id = env.MODEL_SCAN_FALLBACK;
  if (!id) return null;
  const thinking = env.MODEL_SCAN_FALLBACK_THINKING ?? 'default';
  const primary = modelSettings('scan');
  if (primary.id === 'mock' || (id === primary.id && thinking === primary.thinking)) return null;
  return { id, thinking, version: modelVersion(id, thinking) };
}

export function modelVersion(id: string, thinking: ModelThinking): string {
  return thinking === 'default' ? id : `${id}:thinking=${thinking}`;
}

export function openRouterReasoning(thinking: ModelThinking): OpenRouterChatSettings['reasoning'] {
  if (thinking === 'default') return undefined;
  return { effort: thinking === 'off' ? 'none' : thinking };
}
