import { fail, withRep } from '@/lib/api';
import { env } from '@/lib/env';
import { readBytesCapped } from '@/lib/http/body';
import { checkRateLimit } from '@/lib/security/rate-limit';
import { clientTimingSchema } from '@/lib/telemetry/schema';
import { logClientTiming } from '@/lib/telemetry/server';

export const POST = withRep(async (rep, request) => {
  if (!env.TIMINGS_ENABLED) return fail('not_found', 404);

  const limit = await checkRateLimit('timing', rep.userId);
  if (!limit.allowed) return fail('rate_limited', 429);

  let body: unknown;
  try {
    const bytes = await readBytesCapped(request, 1024);
    if (bytes === null) return fail('too_large', 413);
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return fail('invalid_request', 400);
  }

  const parsed = clientTimingSchema.safeParse(body);
  if (!parsed.success) return fail('invalid_request', 400);
  logClientTiming(parsed.data);
  return new Response(null, { status: 204 });
});
