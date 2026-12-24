/**
 * Calls to Gmail and Outlook, for Autopilot (lib/mailbox). The sibling of fixed-api.ts, apart
 * because these need a form or a raw message as the body, and the status of a refusal: what a
 * mail service answered decides whether a message may ever be tried again.
 *
 * The host list is fixed here and never comes from a user, so there is no SSRF surface. An error
 * carries a reason only: never the address called, a token, a message or an answer.
 */

export const MAIL_HOSTS: ReadonlySet<string> = new Set([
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
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || url.port || !MAIL_HOSTS.has(url.hostname)) {
    throw new MailApiError('host_not_allowed', 'not an allowed mail API host');
  }
  try {
    const response = await fetch(url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(request.timeoutMs),
      cache: 'no-store',
      redirect: 'error',
    });
    const text = await response.text();
    return { status: response.status, json: parse(text) };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new MailApiError(
      timedOut ? 'timeout' : 'network',
      timedOut ? `no answer within ${request.timeoutMs}ms` : 'network error',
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
