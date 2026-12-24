import { fail, json, withRep } from '@/lib/api';
import { spendDailyBudget } from '@/lib/security/budget';
import { readBytesCapped } from '@/lib/http/body';
import { visionModel } from '@/lib/ai/models';
import {
  CardReaderUnavailableError,
  readCard,
  readProfileScan,
  readWithFallback,
} from '@/lib/capture/card';
import { isUuid } from '@/lib/domain/ids';
import { emailFinderOn } from '@/lib/enrich/email/store';
import { issueScanReceipt } from '@/lib/enrich/email/scan-receipt';
import { isJpeg } from '@/lib/profile/photo';
import { checkRateLimit } from '@/lib/security/rate-limit';
import type { RepIdentity } from '@/lib/db/server';
import { requestTiming, timed } from '@/lib/telemetry/server';

const MAX_BYTES = 1_500_000;

/** The vision model can be slow on a busy day: the phone waits up to 45 s, so the route may run to 60. */
export const maxDuration = 60;

/**
 * POST /api/capture/card: a photographed business card (JPEG body, resized in the
 * browser) -> proposed form fields. The image goes to the vision model and is never
 * stored, logged or kept: nothing here touches the database. 501 when no vision
 * model is configured.
 */
export const POST = timed('scan', withRep(scanCard));

async function scanCard(rep: RepIdentity, request: Request) {
  const timer = requestTiming();
  const vision = visionModel();
  if (!vision) return fail('scan_not_configured', 501);

  timer?.step('rate_limit');
  const limit = await checkRateLimit('cardScan', rep.userId);
  if (!limit.allowed) return fail('rate_limited', 429);

  timer?.step('body');
  const bytes = await readBytesCapped(request, MAX_BYTES);
  if (bytes === null) return fail('too_large', 413);
  if (bytes.length === 0) return fail('empty', 400);
  if (!isJpeg(bytes)) return fail('not_jpeg', 400);

  // Spent only once the photo is a real JPEG, so a bad upload costs nothing.
  timer?.step('budget');
  const over = await spendDailyBudget(rep.userId, 'cardScan');
  if (over) return over;

  timer?.step('vision');
  try {
    const params = new URL(request.url).searchParams;
    const profile = params.get('source') === 'profile';
    const sessionId = params.get('session_id');
    const reader = profile ? readProfileScan : readCard;
    const fallback = visionModel('fallback');
    const answer = fallback
      ? await readWithFallback(reader, bytes, vision, fallback)
      : { id: vision.id, fields: await reader({ model: vision.model, jpeg: bytes }) };
    timer?.model(answer.id);
    const scan_receipt =
      !profile && sessionId && isUuid(sessionId) && !answer.fields.email && emailFinderOn()
        ? issueScanReceipt(rep.userId, sessionId, answer.fields)
        : undefined;
    return json({ ...answer.fields, scan_receipt });
  } catch (error) {
    if (error instanceof CardReaderUnavailableError) return fail('scan_unavailable', 502);
    throw error;
  }
}
