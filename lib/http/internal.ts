import 'server-only';
import { env } from '@/lib/env';

/**
 * Server-to-self calls: the kick fanning out to /api/jobs/run.
 *
 * The target origin comes from deployment configuration, NEVER from
 * the incoming request. The request carries WORKER_SECRET as a bearer token; if
 * the origin were derived from the caller's Host header, anyone able to influence
 * that header would be handed the secret that authorises the worker routes.
 *
 * Returns whether the call was accepted. Never throws: a dropped fan-out call
 * costs one worker, not correctness — the job it would have run stays queued for
 * the next sweep.
 */
export async function postToSelf(path: string, bearer: string): Promise<boolean> {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error(`postToSelf takes an absolute path, got "${path}"`);
  }

  // Pin protected preview calls to this deployment, even if the branch alias
  // moves. Never forward Vercel credentials to an app URL or a redirect.
  const host = env.VERCEL_URL;
  const preview =
    env.VERCEL_ENV === 'preview' && host && /^[a-z0-9-]+\.vercel\.app$/.test(host)
      ? `https://${host}`
      : undefined;
  const base = new URL(preview ?? env.NEXT_PUBLIC_APP_URL);
  const url = new URL(path, base);
  if (url.origin !== base.origin) throw new Error('Unexpected worker origin');
  const headers: Record<string, string> = { authorization: `Bearer ${bearer}` };
  if (preview && env.VERCEL_AUTOMATION_BYPASS_SECRET) {
    headers['x-vercel-protection-bypass'] = env.VERCEL_AUTOMATION_BYPASS_SECRET;
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      redirect: 'error',
      // The run route answers 202 immediately and works in after(), so this
      // only has to cover the round trip, not the job.
      signal: AbortSignal.timeout(10_000),
      cache: 'no-store',
    });
    return response.ok;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'post_to_self_failed',
        path,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
}
