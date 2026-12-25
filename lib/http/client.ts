/**
 * The browser's only way to call our own API.
 *
 * `lib/http` is the single place in the codebase allowed to touch `fetch`
 * (§22.4, enforced by ESLint). That rule exists for the SSRF surface — the
 * server fetching URLs it did not choose — but keeping browser calls here too
 * means the rule has no exceptions, and an exception is how a rule like this
 * eventually stops being true.
 *
 * SAME ORIGIN ONLY. This is not `safeFetch`: it carries none of the DNS, redirect
 * or size guards, because it is never given an attacker-influenced URL. The
 * assertion below is what keeps that true.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** The call never got an answer: no signal, or too slow. Distinct from the server saying no. */
export class NetworkError extends Error {
  constructor(readonly timedOut: boolean) {
    super(timedOut ? 'The connection is too slow. Try again.' : 'No signal. Try again.');
    this.name = 'NetworkError';
  }
}

/** What the rep reads when a save could not reach us: the notes are safe on the phone. */
export const SAVE_OFFLINE_MESSAGE =
  "No signal. Your notes are kept on this phone. Tap Save again when you're back online.";

/** A call that ran out of time (rather than failing to connect): the notes are still safe. */
export const SAVE_SLOW_MESSAGE =
  'This is taking too long. Your notes are kept on this phone. Try again in a moment.';

export type RequestOptions = {
  /** Give up after this long (the whole call, answer included). */
  timeoutMs?: number;
  /** Lets the caller cancel a request that has been superseded. */
  signal?: AbortSignal;
};

/**
 * Applies the deadline and cancellation to both fetch and the response body.
 * Callers that cancel a request can inspect their signal to distinguish cancellation.
 */
async function withDeadline<T>(
  options: RequestOptions | undefined,
  run: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  const { timeoutMs, signal: outer } = options ?? {};
  if (timeoutMs === undefined && !outer) return run(undefined);

  const controller = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => controller.abort();
  if (outer?.aborted) controller.abort();
  else outer?.addEventListener('abort', onOuterAbort, { once: true });
  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          if (controller.signal.aborted) return;
          timedOut = true;
          controller.abort();
        }, timeoutMs);
  try {
    controller.signal.throwIfAborted();
    const result = await run(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } catch (caught) {
    if (outer?.aborted && !timedOut) throw new DOMException('Cancelled', 'AbortError');
    if (controller.signal.aborted) throw new NetworkError(timedOut);
    throw caught;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * The message to show for a failed call. A validation failure carries the first
 * rule that broke ("Enter a valid email address."), which is far more useful than
 * the machine code ("invalid_request"); otherwise the code, then the status.
 */
export function failureMessage(parsed: unknown, fallback: string): string {
  if (typeof parsed !== 'object' || parsed === null) return fallback;
  const body = parsed as { error?: unknown; issues?: unknown; message?: unknown };
  // A spent daily budget carries a plain sentence for the rep to read as it is.
  if (body.error === 'daily_limit' && typeof body.message === 'string') return body.message;
  if (Array.isArray(body.issues)) {
    const first = body.issues[0] as { message?: unknown } | undefined;
    if (first && typeof first.message === 'string' && first.message) return first.message;
  }
  return 'error' in body ? String(body.error) : fallback;
}

/** The message of a daily-budget refusal (429), or null for any other failure. */
export function dailyLimitMessage(caught: unknown): string | null {
  if (
    caught instanceof ApiError &&
    caught.status === 429 &&
    caught.message.startsWith('Daily limit')
  ) {
    return caught.message;
  }
  return null;
}

function assertSameOrigin(path: string): void {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error(`apiFetch takes a same-origin path, got "${path}"`);
  }
}

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  assertSameOrigin(path);
  try {
    return await fetch(path, { cache: 'no-store', ...init });
  } catch (error) {
    throw new NetworkError(error instanceof DOMException && error.name === 'TimeoutError');
  }
}

async function responseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof TypeError) throw new NetworkError(false);
    if (error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name)) {
      throw new NetworkError(error.name === 'TimeoutError');
    }
    throw error;
  }
}

async function apiFailure(response: Response, fallback: string) {
  let parsed: unknown;
  try {
    parsed = await responseJson(response);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const code =
    parsed && typeof parsed === 'object' && 'error' in parsed && typeof parsed.error === 'string'
      ? parsed.error
      : undefined;
  return new ApiError(response.status, failureMessage(parsed, fallback), code, parsed);
}

/** A read that has not answered in this long is not going to: polls must not hang forever. */
const DEFAULT_GET_TIMEOUT_MS = 20_000;

/**
 * GET a same-origin JSON endpoint. Throws ApiError on a non-2xx response, and
 * NetworkError on no signal or a missed deadline (20s unless `timeoutMs` says otherwise).
 */
export function apiGet<T>(
  path: string,
  options?: RequestOptions & { headers?: HeadersInit },
): Promise<T> {
  return withDeadline({ timeoutMs: DEFAULT_GET_TIMEOUT_MS, ...options }, async (signal) => {
    const response = await apiFetch(path, { headers: options?.headers, signal });
    if (!response.ok) {
      throw await apiFailure(response, `GET ${path} failed with ${response.status}`);
    }
    return (await responseJson(response)) as T;
  });
}

/** A write that has not answered in this long is not going to (callers may pass their own). */
const DEFAULT_SEND_TIMEOUT_MS = 20_000;
/** Photos are bigger and cross slow mobile links: they get longer than a JSON write. */
const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;

/**
 * POST, PUT, PATCH or DELETE JSON to a same-origin endpoint. A missed deadline (20s unless
 * `timeoutMs` says otherwise) is a NetworkError, like apiGet.
 */
export function apiSend<T>(
  path: string,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown,
  options?: RequestOptions & { headers?: HeadersInit },
): Promise<T> {
  return withDeadline({ timeoutMs: DEFAULT_SEND_TIMEOUT_MS, ...options }, async (signal) => {
    const headers = new Headers(options?.headers);
    headers.set('content-type', 'application/json');
    const response = await apiFetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });

    if (!response.ok) {
      throw await apiFailure(response, `${method} ${path} failed with ${response.status}`);
    }

    return (await responseJson(response)) as T;
  });
}

/**
 * POST a binary body or a multipart form to a same-origin endpoint. Throws ApiError on non-2xx, and
 * NetworkError on no signal or a missed deadline (60s unless `timeoutMs` says otherwise).
 */
export function apiUpload<T>(
  path: string,
  body: Blob | FormData,
  options?: RequestOptions,
): Promise<T> {
  return withDeadline({ timeoutMs: DEFAULT_UPLOAD_TIMEOUT_MS, ...options }, async (signal) => {
    const response = await apiFetch(path, {
      method: 'POST',
      headers:
        body instanceof Blob
          ? { 'content-type': body.type || 'application/octet-stream' }
          : undefined,
      body,
      signal,
    });

    if (!response.ok) {
      throw await apiFailure(response, `POST ${path} failed with ${response.status}`);
    }

    return (await responseJson(response)) as T;
  });
}
