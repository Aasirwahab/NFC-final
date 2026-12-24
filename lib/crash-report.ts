import 'server-only';
import { alert } from '@/lib/alert';
import { crashClass, errorClass } from '@/lib/domain/crash';

export async function reportCrash(
  source: 'server' | 'browser',
  classification: unknown,
  route: string,
) {
  try {
    const sha = process.env.VERCEL_GIT_COMMIT_SHA ?? '';
    await alert(source === 'server' ? 'server_crash' : 'browser_crash', {
      class: crashClass(classification),
      route,
      release: /^[a-f\d]{7,64}$/i.test(sha) ? sha.slice(0, 12) : 'unknown',
      count: 1,
    });
  } catch {
    // Reporting is best-effort even when the alert sink is failing.
  }
}

export async function reportServerCrash(error: unknown, routePattern: string) {
  try {
    // Next supplies source-defined patterns. Reject query strings, escaping and fragments.
    const route = /^\/[a-z0-9_./()[\]-]*$/i.test(routePattern) ? routePattern : 'unknown';
    await reportCrash('server', errorClass(error), route);
  } catch {
    // Even inspecting a thrown value can fail.
  }
}

// withRep turns thrown handler errors into JSON 500s before Next can see them.
// These literal prefixes group the common rep endpoints. Ignore the remaining path.
export async function reportRepRouteCrash(error: unknown, request: Request) {
  try {
    const [, api, resource, id] = new URL(request.url).pathname.split('/');
    const route =
      api === 'api' && resource === 'sessions'
        ? id && /^[\da-f-]{36}$/i.test(id)
          ? '/api/sessions/[id]/[...action]'
          : '/api/sessions'
        : '/api/[...route]';
    await reportServerCrash(error, route);
  } catch {
    // Keep the original failure response available.
  }
}
