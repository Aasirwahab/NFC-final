import { after } from 'next/server';

/**
 * The alerts worth waking up for (spec §24.2), as one structured log line each.
 *
 * `level: "alert"` is the thing to filter on in a log drain. A few events are also
 * emailed to STAFF_EMAILS (see `lib/alert-notify.ts`); that is the only channel
 * beyond the log, and it needs no new dependency. Sentry is not wired
 * (SENTRY_DSN is optional in the env schema).
 */
export function alert(event: string, details: Record<string, unknown>): Promise<void> {
  console.error(
    JSON.stringify({ level: 'alert', event, at: new Date().toISOString(), ...details }),
  );

  // Lazy: an alert must never throw, wait, or pull the env/mailer modules into a caller
  // that only wanted a log line. The send is registered with Next's after() so a serverless
  // function is kept alive until the email has gone; outside a request (a script, a test)
  // after() throws and the promise simply runs on its own.
  const send = Promise.all([
    record(event, details),
    import('./alert-notify').then((m) => m.notifyStaff(event, details)).catch(() => {}),
  ]).then(() => {});
  try {
    after(send);
  } catch {
    // The caller may still await the delivery outside a request.
  }
  return send;
}

const SECRETISH =
  /key|token|secret|password|passwd|cookie|authorization|email|phone|name|auth|bearer|dsn|url|ip|address|message|error|header|body/i;

const VALUE_PATTERNS: RegExp[] = [
  /bearer\s+\S+/gi,
  /[a-z][a-z0-9+.-]*:\/\/\S+/gi, // URLs (credentials, query strings)
  /[^\s@]+@[^\s@]+\.[^\s@]+/g, // emails
  /\+?\d[\d\s().-]{7,}\d/g, // phone numbers
  /\b[A-Fa-f0-9]{24,}\b/g, // long hex
  /\b[A-Za-z0-9_+/=-]{32,}\b/g, // long base64 / token-like
];

/** Replace anything in a string value that looks like a secret or personal detail. */
export function scrubValue(value: string): string {
  return VALUE_PATTERNS.reduce((v, re) => v.replace(re, '[redacted]'), value);
}

/** The reason that tells two alerts of one event apart (e.g. which limit failed). */
export function reasonKey(details: Record<string, unknown>): string {
  for (const k of ['reason', 'limit', 'budget', 'type', 'source']) {
    const v = details[k];
    if (typeof v === 'string' || typeof v === 'number') return scrubValue(String(v)).slice(0, 120);
  }
  return '';
}

/** Search providers with the same failure still need separate staff alerts. */
export function alertDedupKey(event: string, details: Record<string, unknown>): string {
  if (event === 'server_crash' || event === 'browser_crash') {
    return [details.class, details.release, details.route].join(':').slice(0, 120);
  }
  const reason = reasonKey(details);
  if (event !== 'search_unavailable' || typeof details.provider !== 'string') {
    return reason;
  }
  return `${scrubValue(details.provider)}:${reason}`.slice(0, 120);
}

/** Short scalars only, nothing that looks like a secret or personal detail. */
export function safeDetails(
  details: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(details).slice(0, 20)) {
    if (SECRETISH.test(k)) continue;
    if (typeof v === 'string') out[k] = scrubValue(v).slice(0, 200);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/** Best-effort: record or bump the row the /ops card reads. Never throws, never awaited. */
async function record(event: string, details: Record<string, unknown>): Promise<void> {
  try {
    const { serviceClient } = await import('./db/service');
    await serviceClient().rpc('record_staff_alert', {
      p_event: event.slice(0, 64),
      p_key: alertDedupKey(event, details),
      p_details: safeDetails(details),
    });
  } catch {
    // The log line already went out; a failed insert must not become a second failure.
  }
}
