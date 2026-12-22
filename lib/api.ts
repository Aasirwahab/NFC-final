import 'server-only';
import { NextResponse } from 'next/server';
import { repMayUseApp } from '@/lib/auth/approval';
import { usesSingleApiAuth } from '@/lib/auth/single-auth-routes';
import { getRep, type RepIdentity } from '@/lib/db/server';

/**
 * Shared route-handler plumbing.
 *
 * Every rep route verifies the session server-side and scopes every query by
 * user_id. RLS is the backstop, not the only check (§22.6) — and since these
 * routes hold the service role, RLS is not a check on this path at all.
 */

export function json<T>(data: T, init?: ResponseInit): NextResponse {
  return NextResponse.json(data, init);
}

/**
 * An error the client can branch on. The `error` field is a stable machine code,
 * never a sentence — the contract in §15.4 depends on it.
 */
export function fail(code: string, status: number, extra?: Record<string, unknown>): NextResponse {
  return NextResponse.json({ error: code, ...extra }, { status });
}

/**
 * Wraps a handler so it only runs for a signed-in rep.
 *
 * The return type is `Response`, not `NextResponse`: the CSV export streams a
 * plain Response, and narrowing this would force it to fake one.
 */
export function withRep<Args extends unknown[]>(
  handler: (rep: RepIdentity, request: Request, ...args: Args) => Promise<Response>,
) {
  async function handle(request: Request, args: Args, authHeaders?: Headers): Promise<Response> {
    const rep = authHeaders ? await getRep(authHeaders) : await getRep();
    if (!rep) return fail('unauthenticated', 401);
    // Invitation-only early access: signed in is not enough.
    const approval = await repMayUseApp(rep.confirmedEmail ?? '');
    if (approval === null) return fail('approval_unavailable', 503);
    if (!approval) return fail('not_approved', 403);

    try {
      return await handler(rep, request, ...args);
    } catch (error) {
      // Never leak an internal message to a client. The log keeps the detail.
      console.error(
        JSON.stringify({
          event: 'route_error',
          path: new URL(request.url).pathname,
          userId: rep.userId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return fail('internal_error', 500);
    }
  }

  return async (request: Request, ...args: Args): Promise<Response> => {
    if (
      !usesSingleApiAuth(
        new URL(request.url).pathname,
        request.method,
        process.env.API_SINGLE_AUTH === 'true',
      )
    ) {
      return handle(request, args);
    }

    const authHeaders = new Headers();
    const response = await handle(request, args, authHeaders);
    if (authHeaders.keys().next().done) return response;

    // Next merges the route's cookie writes. Carry the auth cache headers
    // onto the response too, without reading or buffering the body.
    const headers = new Headers(response.headers);
    authHeaders.forEach((value, key) => headers.set(key, value));
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

/** Parses a JSON body, returning null rather than throwing on malformed input. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}
