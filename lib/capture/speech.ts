import 'server-only';

import { z } from 'zod';
import { reportAiProviderFailure } from '@/lib/ai/provider-alert';
import { env } from '@/lib/env';
import { callFixedApi, FixedApiError } from '@/lib/http/fixed-api';
import { requestTiming } from '@/lib/telemetry/server';

const formats = {
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
} as const;

const signatures = {
  'audio/mp4': [0x66, 0x74, 0x79, 0x70], // ftyp, after the box size
  'audio/webm': [0x1a, 0x45, 0xdf, 0xa3], // EBML
  'audio/ogg': [0x4f, 0x67, 0x67, 0x53], // OggS
} as const;

type AudioType = keyof typeof formats;

export function checkedAudioType(type: string, bytes: Uint8Array): AudioType | null {
  const base = type.split(';')[0]!.trim().toLowerCase();
  if (!Object.hasOwn(signatures, base)) return null;
  const mime = base as AudioType;
  const offset = mime === 'audio/mp4' ? 4 : 0;
  return signatures[mime].every((byte, index) => bytes[offset + index] === byte) ? mime : null;
}

export function speechModel(which: 'primary' | 'fallback' = 'primary'): string | null {
  const id = which === 'primary' ? env.MODEL_SPEECH : env.MODEL_SPEECH_FALLBACK;
  return id && id !== 'mock' && env.MODEL_API_KEY && env.MODEL_PROVIDER === 'openrouter'
    ? id
    : null;
}

const answerSchema = z.object({
  text: z.string().trim().min(1),
  words: z
    .array(
      z.object({
        word: z.string(),
        speaker: z.number().int().nullish(),
        speaker_label: z.string().trim().nullish(),
      }),
    )
    .optional(),
});

function formatAnswer(answer: z.infer<typeof answerSchema>, both: boolean) {
  const words = answer.words?.filter(({ word }) => word.trim());
  if (
    !both ||
    !words?.length ||
    !words.some((word) => word.speaker_label || word.speaker != null)
  ) {
    return { text: answer.text, speakers: false };
  }

  const speakerNumbers = new Map<string | number, number>();
  const lines: { speaker: number | undefined; words: string[] }[] = [];
  for (const word of words) {
    const label = word.speaker ?? (word.speaker_label || undefined);
    if (label !== undefined && !speakerNumbers.has(label)) {
      speakerNumbers.set(label, speakerNumbers.size + 1);
    }
    const speaker = label === undefined ? undefined : speakerNumbers.get(label);
    const last = lines.at(-1);
    if (last && last.speaker === speaker) last.words.push(word.word.trim());
    else lines.push({ speaker, words: [word.word.trim()] });
  }
  return {
    text: lines
      .map(({ speaker, words }) => (speaker ? `Speaker ${speaker}: ` : '') + words.join(' '))
      .join('\n'),
    speakers: true,
  };
}

export class SpeechUnavailableError extends Error {
  constructor() {
    super('speech_unavailable');
  }
}

const DEADLINE_MS = 45_000;
const PRIMARY_WITH_FALLBACK_MS = 30_000;

/** Bound the full attempt, including response parsing, and cancel its transport. */
async function attempt(
  work: (signal: AbortSignal) => Promise<unknown>,
  ms: number,
  outer: AbortSignal,
) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, outer]);
  signal.throwIfAborted();
  let onAbort: () => void;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(new SpeechUnavailableError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await Promise.race([work(signal), stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort!);
  }
}

export async function transcribeSpeech(input: {
  primary: string;
  fallback: string | null;
  bytes: Uint8Array;
  type: AudioType;
  mode: 'recap' | 'both';
  keyterms: string[];
  signal: AbortSignal;
}) {
  const deadline = performance.now() + DEADLINE_MS;
  const audio = { data: Buffer.from(input.bytes).toString('base64'), format: formats[input.type] };
  const both = input.mode === 'both';
  const models = input.fallback ? [input.primary, input.fallback] : [input.primary];
  const timing = requestTiming();
  for (const [index, model] of models.entries()) {
    if (input.signal.aborted) break;
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) break;
    const ms =
      index === 0 && input.fallback ? Math.min(remaining, PRIMARY_WITH_FALLBACK_MS) : remaining;
    timing?.step(index === 0 ? 'primary' : 'fallback');
    timing?.model(model);
    timing?.providerCalls(index + 1);
    try {
      const raw = await attempt(
        (signal) =>
          callFixedApi({
            url: 'https://openrouter.ai/api/v1/audio/transcriptions',
            headers: { authorization: `Bearer ${env.MODEL_API_KEY}` },
            body: {
              model,
              input_audio: audio,
              provider: { zdr: true, data_collection: 'deny' },
              ...(input.keyterms.length ? { keyterms: input.keyterms } : {}),
              ...(both
                ? { response_format: 'verbose_json', diarize: true }
                : { response_format: 'json' }),
            },
            timeoutMs: ms,
            redirect: 'error',
            signal,
          }),
        ms,
        input.signal,
      );
      const parsed = answerSchema.safeParse(raw);
      if (parsed.success && !input.signal.aborted) return formatAnswer(parsed.data, both);
    } catch (error) {
      // Forward only the fixed HTTP status, never upstream messages or bodies.
      if (error instanceof FixedApiError && !input.signal.aborted) {
        reportAiProviderFailure({ status: error.status }, model, 'openrouter');
      }
    }
  }
  throw new SpeechUnavailableError();
}
