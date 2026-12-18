import { fail } from '@/lib/api';
import { sameOrigin } from '@/lib/security/origin';
import { recordLandingEvent } from '@/lib/landing/record-event';
import { feedbackSignals } from '@/lib/landing/signals';

export async function POST(
  request: Request,
  context: { params: Promise<{ code: string; signal: string }> },
) {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const { code, signal } = await context.params;
  const event = feedbackSignals.find(([slug]) => slug === signal);
  if (!event) return fail('bad_request', 400);
  return recordLandingEvent(code, event[1]);
}
