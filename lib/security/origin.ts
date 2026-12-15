import { env } from '@/lib/env';

/** The app origin, its www/apex twin, and any ALLOWED_ORIGINS. Nothing else (no wildcards, no previews). */
export function allowedOrigins(appUrl: string, extra: readonly string[] = []): Set<string> {
  const out = new Set<string>(extra);
  try {
    const { origin, protocol, hostname, port } = new URL(appUrl);
    out.add(origin);
    // Only a registrable-looking host has a twin; never for localhost or an IP.
    if (hostname.includes('.') && !/^[\d.]+$/.test(hostname) && !hostname.includes(':')) {
      const twin = hostname.startsWith('www.') ? hostname.slice(4) : `www.${hostname}`;
      out.add(`${protocol}//${twin}${port ? `:${port}` : ''}`);
    }
  } catch {
    // An unparseable app URL allows only the extras.
  }
  return out;
}

/**
 * True when the request comes from one of our own origins. A browser always sends Origin
 * on a cross-site or same-site POST, so a missing or different one is a script or another
 * site. Without Origin, a browser's Sec-Fetch-Site: same-origin (which a page script
 * cannot forge) is accepted; anything else is refused.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return request.headers.get('sec-fetch-site') === 'same-origin';
  return allowedOrigins(env.NEXT_PUBLIC_APP_URL, env.ALLOWED_ORIGINS ?? []).has(origin);
}
