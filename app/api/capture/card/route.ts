import { fail, json, withRep } from '@/lib/api';
import { spendDailyBudget } from '@/lib/security/budget';
import { readBytesCapped } from '@/lib/http/body';
import { visionModel } from '@/lib/ai/models';
import { CardReaderUnavailableError, readCard, readProfileScan } from '@/lib/capture/card';
import { isJpeg } from '@/lib/profile/photo';
import { checkRateLimit } from '@/lib/security/rate-limit';

const MAX_BYTES = 1_500_000;

/** The vision model can be slow on a busy day: the phone waits up to 45 s, so the route may run to 60. */
export const maxDuration = 60;

/**
 * POST /api/capture/card: a photographed business card (JPEG body, resized in the
 * browser) -> proposed form fields. The image goes to the vision model and is never
 * stored, logged or kept: nothing here touches the database. 501 when no vision
 * model is configured.
 */
export const POST = withRep(async (rep, request) => {
  const vision = visionModel();
  if (!vision) return fail('scan_not_configured', 501);

  const limit = await checkRateLimit('cardScan', rep.userId);
  if (!limit.allowed) return fail('rate_limited', 429);

  const bytes = await readBytesCapped(request, MAX_BYTES);
  if (bytes === null) return fail('too_large', 413);
  if (bytes.length === 0) return fail('empty', 400);
  if (!isJpeg(bytes)) return fail('not_jpeg', 400);

  // Spent only once the photo is a real JPEG, so a bad upload costs nothing.
  const over = await spendDailyBudget(rep.userId, 'cardScan');
  if (over) return over;

  try {
    const reader =
      new URL(request.url).searchParams.get('source') === 'profile' ? readProfileScan : readCard;
    return json(await reader({ model: vision.model, jpeg: bytes }));
  } catch (error) {
    if (error instanceof CardReaderUnavailableError) return fail('scan_unavailable', 502);
    throw error;
  }
});
