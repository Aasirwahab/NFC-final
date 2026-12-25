import { json } from '@/lib/api';
import { recordLandingEvent } from '@/lib/landing/record-event';

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  const { code } = await context.params;
  try {
    return await recordLandingEvent(code, 'page_returned', request);
  } catch {
    console.error(JSON.stringify({ event: 'page_return_unavailable' }));
    return json({ ok: true });
  }
}
