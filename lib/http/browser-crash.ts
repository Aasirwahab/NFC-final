import { browserCrashRoute, errorClass } from '@/lib/domain/crash';

const reported = new WeakSet<object>();
const reportedPrimitives = new Set<string>();

export async function reportBrowserCrash(error: unknown) {
  try {
    const kind = errorClass(error);
    const route = browserCrashRoute(location.pathname);
    if ((typeof error === 'object' && error !== null) || typeof error === 'function') {
      // Next already reported this server-rendered error.
      if ('digest' in error && error.digest) return;
      if (reported.has(error)) return;
      reported.add(error);
    } else {
      const key = `${kind}|${route}`;
      if (reportedPrimitives.has(key)) return;
      reportedPrimitives.add(key);
    }
    await fetch('/api/telemetry/crash', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ class: kind, route }),
      referrerPolicy: 'no-referrer',
      keepalive: true,
    });
  } catch {
    // Dropping a report is safe when the user is offline or already on an error page.
  }
}
