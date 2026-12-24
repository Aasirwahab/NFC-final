/**
 * Calls to Gmail and Outlook, for Autopilot (lib/mailbox). The sibling of fixed-api.ts, apart
 * because these need a form or a raw message as the body, and the status of a refusal: what a
 * mail service answered decides whether a message may ever be tried again.
 *
 * The host list is fixed here and never comes from a user, so there is no SSRF surface. An error
 * carries a reason only: never the address called, a token, a message or an answer.
 */

const MAIL_HOSTS = new Set([
  'oauth2.googleapis.com',
  'gmail.googleapis.com',
  'login.microsoftonline.com',
  'graph.microsoft.com',
]);

export type MailApiRequest = {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
};
/** `json` is null when the answer is not JSON. */
export type MailApi = (request: MailApiRequest) => Promise<{ status: number; json: unknown }>;

export class MailApiError extends Error {
  constructor(
    readonly reason: 'host_not_allowed' | 'timeout' | 'network',
    message: string,
  ) {
    super(message);
    this.name = 'MailApiError';
  }
}

/** Any status is an answer. Throws only when there was none. */
export const callMailApi: MailApi = async (request) => {
  const url = URL.parse(request.url);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    !MAIL_HOSTS.has(url.hostname)
  ) {
    throw new MailApiError('host_not_allowed', 'not an allowed mail API host');
  }
  let signal: AbortSignal | undefined;
  try {
    signal = AbortSignal.timeout(request.timeoutMs);
    const response = await fetch(url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal,
      cache: 'no-store',
      redirect: 'error',
    });
    if (response.redirected || [301, 302, 303, 307, 308].includes(response.status)) {
      throw new MailApiError('network', 'network error');
    }
    const text = await response.text();
    return { status: response.status, json: parse(text) };
  } catch {
    const timedOut = signal?.aborted === true;
    throw new MailApiError(
      timedOut ? 'timeout' : 'network',
      timedOut ? 'mail API timed out' : 'network error',
    );
  }
};

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
