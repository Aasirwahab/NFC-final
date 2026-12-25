import { z } from 'zod';
import { fail, json, withRep } from '@/lib/api';
import {
  checkedAudioType,
  speechModel,
  SpeechUnavailableError,
  transcribeSpeech,
} from '@/lib/capture/speech';
import { readBytesCapped } from '@/lib/http/body';
import { spendDailyBudget } from '@/lib/security/budget';
import { checkRateLimit } from '@/lib/security/rate-limit';
import { requestTiming, timed } from '@/lib/telemetry/server';

const MAX_BYTES = 3_000_000;
const modeSchema = z.enum(['recap', 'both']);
const keytermsSchema = z.array(z.string().trim().min(1).max(60)).max(40);

export const maxDuration = 60;

export const POST = timed(
  'speech',
  withRep(async (rep, request) => {
    const timer = requestTiming();
    const primary = speechModel();
    if (!primary) return fail('speech_not_configured', 501);

    timer?.step('rate_limit');
    const limit = await checkRateLimit('speech', rep.userId);
    if (!limit.allowed) return fail('rate_limited', 429);

    timer?.step('body');
    const contentType = request.headers.get('content-type') ?? '';
    if (!/^multipart\/form-data\s*;/i.test(contentType)) return fail('invalid_request', 400);

    let form: FormData;
    try {
      const upload = await readBytesCapped(request, MAX_BYTES);
      if (upload === null) return fail('too_large', 413);
      form = await new Response(new Uint8Array(upload), {
        headers: { 'content-type': contentType },
      }).formData();
    } catch {
      return fail('invalid_request', 400);
    }

    const audio = form.getAll('audio');
    const modes = form.getAll('mode');
    const terms = form.getAll('keyterms');
    if (audio.length !== 1 || modes.length !== 1 || terms.length !== 1) {
      return fail('invalid_request', 400);
    }
    const [file] = audio;
    const mode = modeSchema.safeParse(modes[0]);
    if (!mode.success || !(file instanceof File) || typeof terms[0] !== 'string') {
      return fail('invalid_request', 400);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = checkedAudioType(file.type, bytes);
    if (!type) return fail('invalid_audio', 400);

    let rawTerms: unknown;
    try {
      rawTerms = JSON.parse(terms[0]);
    } catch {
      return fail('invalid_request', 400);
    }
    const keyterms = keytermsSchema.safeParse(rawTerms);
    if (!keyterms.success) return fail('invalid_request', 400);

    timer?.step('budget');
    if (request.signal.aborted) return fail('speech_unavailable', 502);
    const over = await spendDailyBudget(rep.userId, 'speech');
    if (over) return over;

    try {
      return json(
        await transcribeSpeech({
          primary,
          fallback: speechModel('fallback'),
          bytes,
          type,
          mode: mode.data,
          keyterms: keyterms.data,
          signal: request.signal,
        }),
        { headers: { 'Cache-Control': 'no-store' } },
      );
    } catch (error) {
      if (error instanceof SpeechUnavailableError) return fail('speech_unavailable', 502);
      throw error;
    }
  }),
);
