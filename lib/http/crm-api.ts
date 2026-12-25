export type CrmRequest = {
  url: string;
  method: 'GET' | 'POST' | 'PATCH';
  headers: Record<string, string>;
  body?: string;
};

export type CrmHttp = (request: CrmRequest) => Promise<{
  status: number;
  json: unknown;
  retryAfter?: string | null;
}>;

export class CrmError extends Error {
  constructor(
    readonly reason: 'network' | 'retry' | 'unauthorized' | 'refused' | 'conflict' | 'missing',
    readonly delay = 0,
    // For a create, only a definitive rejection allows another POST.
    readonly rejected = false,
  ) {
    super(reason);
  }
}

const origins = new Set(['https://api.hubspot.com', 'https://api.hubapi.com']);

export const callCrmApi: CrmHttp = async ({ url, method, headers, body }) => {
  const parsed = URL.parse(url);
  if (!parsed || !origins.has(parsed.origin) || parsed.username || parsed.password) {
    throw new CrmError('refused');
  }
  try {
    const response = await fetch(parsed, {
      method,
      headers,
      body,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const json: unknown = await response.text().then((value) => {
      try {
        return JSON.parse(value) as unknown;
      } catch {
        return null;
      }
    });
    return { status: response.status, json, retryAfter: response.headers.get('retry-after') };
  } catch {
    throw new CrmError('network');
  }
};

export const MAX_RETRY_AFTER_SECONDS = 24 * 60 * 60;

export function retryAfterSeconds(value?: string | null, now = Date.now()): number {
  if (!value) return 0;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - now) / 1000;
  return Number.isNaN(seconds)
    ? 0
    : Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(0, Math.ceil(seconds)));
}
