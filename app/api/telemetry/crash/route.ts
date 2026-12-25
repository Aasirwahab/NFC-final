import { reportCrash } from '@/lib/crash-report';
import { isBrowserCrashRoute } from '@/lib/domain/crash';
import { sameOrigin } from '@/lib/security/origin';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

const MAX_BYTES = 256;

export async function POST(request: Request) {
  try {
    if (!sameOrigin(request)) return new Response(null, { status: 403 });
    const { allowed } = await checkRateLimit('browserCrash', clientIp(request.headers));
    if (!allowed) return new Response(null, { status: 429 });
    if (Number(request.headers.get('content-length')) > MAX_BYTES)
      return new Response(null, { status: 413 });

    const reader = request.body?.getReader();
    if (!reader) return new Response(null, { status: 400 });
    const bytes = new Uint8Array(MAX_BYTES);
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        return new Response(null, { status: 413 });
      }
      bytes.set(value, size);
      size += value.length;
    }
    let body: { class?: unknown; route?: unknown } | null;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
    } catch {
      return new Response(null, { status: 400 });
    }
    if (!body || typeof body.route !== 'string' || !isBrowserCrashRoute(body.route))
      return new Response(null, { status: 400 });
    await reportCrash('browser', body.class, body.route);
  } catch {
    // This endpoint must stay quiet if reporting is unavailable.
  }
  return new Response(null, { status: 204 });
}
