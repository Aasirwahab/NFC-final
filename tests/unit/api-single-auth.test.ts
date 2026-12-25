import 'next/dist/server/node-environment-baseline';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import type { RouteKind } from 'next/dist/server/route-kind';
import { AppRouteRouteModule } from 'next/dist/server/route-modules/app-route/module';
import type { CookieMethodsServer } from '@supabase/ssr';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fail, withRep } from '@/lib/api';
import { REP_DEVICE_COOKIE } from '@/lib/domain/audience';
import { proxy } from '@/proxy';

const state = vi.hoisted(() => ({
  getUser: vi.fn(),
  approval: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://auth.example.test',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test',
  },
}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: state.approval }));
vi.mock('@supabase/ssr', () => ({
  createServerClient: (
    _url: string,
    _key: string,
    { cookies }: { cookies: CookieMethodsServer },
  ) => ({
    auth: { getUser: () => state.getUser(cookies) },
  }),
}));

const user = { id: 'synthetic-rep', email_confirmed_at: '2026-01-01' };
const pathname = '/api/leads/export';
const request = (path = pathname, method = 'GET', headers?: HeadersInit) =>
  new NextRequest(new URL(path, 'https://app.example.test'), { method, headers });

beforeEach(() => {
  state.getUser.mockReset().mockResolvedValue({ data: { user }, error: null });
  state.approval.mockReset().mockResolvedValue(true);
});

afterEach(() => vi.unstubAllEnvs());

describe('rep API proxy', () => {
  it.each([undefined, 'false'])(
    'still verifies the session with API_SINGLE_AUTH=%s',
    async (flag) => {
      vi.stubEnv('API_SINGLE_AUTH', flag);
      const response = await proxy(request());
      expect(state.getUser).toHaveBeenCalledTimes(1);
      expect(response.cookies.get(REP_DEVICE_COOKIE)?.value).toBe(user.id);
    },
  );

  it('keeps the malformed session page 404 and refreshes the dual-audience page', async () => {
    vi.stubEnv('API_SINGLE_AUTH', 'true');
    expect((await proxy(request('/sessions/malformed'))).status).toBe(404);
    expect(state.getUser).not.toHaveBeenCalled();
    expect((await proxy(request('/c/synthetic'))).cookies.get(REP_DEVICE_COOKIE)?.value).toBe(
      user.id,
    );
    expect(state.getUser).toHaveBeenCalledTimes(1);
  });

  it('skips only methods protected by withRep across app/api', async () => {
    const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
    for (const entry of readdirSync('app/api', { recursive: true, encoding: 'utf8' })) {
      if (!/(^|\/)route\.[jt]sx?$/.test(entry)) continue;
      const source = ts.createSourceFile(
        entry,
        readFileSync(join('app/api', entry), 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      const wrapper = source.statements
        .filter(ts.isImportDeclaration)
        .filter(
          (node) =>
            ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === '@/lib/api',
        )
        .map((node) => node.importClause?.namedBindings)
        .filter(
          (bindings): bindings is ts.NamedImports => !!bindings && ts.isNamedImports(bindings),
        )
        .flatMap((bindings) => bindings.elements)
        .find((binding) => (binding.propertyName ?? binding.name).text === 'withRep')?.name.text;
      const protectedMethods = source.statements
        .filter(ts.isVariableStatement)
        .filter((node) =>
          node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
        )
        .flatMap((node) => [...node.declarationList.declarations])
        .filter(({ initializer }) => {
          // timed('journey', withRep(handler)) is still protected by withRep.
          const call =
            initializer &&
            ts.isCallExpression(initializer) &&
            initializer.expression.getText(source) === 'timed'
              ? initializer.arguments[1]
              : initializer;
          return (
            call &&
            ts.isCallExpression(call) &&
            ts.isIdentifier(call.expression) &&
            call.expression.text === wrapper
          );
        })
        .map(({ name }) => name.getText(source));
      // Next serves HEAD through GET unless the route provides a HEAD handler.
      const explicitHead = source.statements.some((node) =>
        /\bexport\s+(?:(?:async\s+)?function|const|let)\s+HEAD\b/.test(node.getText(source)),
      );
      if (protectedMethods.includes('GET') && !explicitHead) protectedMethods.push('HEAD');

      const path =
        '/api/' +
        entry
          .replace(/\/?route\.[jt]sx?$/, '')
          .replace(/\[[^/]+?\]/g, '00000000-0000-0000-0000-000000000001');
      for (const method of methods) {
        vi.stubEnv('API_SINGLE_AUTH', 'false');
        state.getUser.mockClear();
        await proxy(request(path, method));
        const before = state.getUser.mock.calls.length;

        vi.stubEnv('API_SINGLE_AUTH', 'true');
        state.getUser.mockClear();
        await proxy(request(path, method));
        expect(state.getUser.mock.calls.length, method + ' ' + entry).toBe(
          protectedMethods.includes(method) ? 0 : before,
        );
      }
    }
  });
});

/** Let Next merge cookies from its real route-handler cookie store into the response. */
async function runRoute(req: NextRequest, GET: ReturnType<typeof withRep>) {
  const route = new AppRouteRouteModule({
    definition: {
      kind: 'APP_ROUTE' as RouteKind.APP_ROUTE,
      page: pathname + '/route',
      pathname,
      bundlePath: '',
      filename: '',
    },
    distDir: '.next',
    relativeProjectDir: '.',
    resolvedPagePath: pathname,
    nextConfigOutput: undefined,
    userland: () => ({ GET, generateStaticParams: undefined }),
  });
  return route.handle(req, {
    params: undefined,
    renderOpts: {
      cacheLifeProfiles: { default: { stale: 0, revalidate: 1, expire: 2 } },
      staticPageGenerationTimeout: 60,
      cacheComponents: false,
      validationLevel: 'warning',
      waitUntil: undefined,
      onClose() {},
      onAfterTaskError: undefined,
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 30_000,
        durableUseCacheEntries: false,
      },
    },
    previewProps: { previewModeId: '', previewModeEncryptionKey: '', previewModeSigningKey: '' },
    sharedContext: { buildId: 'test', deploymentId: '' },
  });
}

describe('single auth route responses', () => {
  it.each([
    { flag: 'false', cacheControl: 'public, max-age=60', writesDevice: false },
    { flag: 'true', cacheControl: 'private, no-store', writesDevice: true },
  ])(
    'handles the device cookie with API_SINGLE_AUTH=$flag and no refresh',
    async ({ flag, cacheControl, writesDevice }) => {
      vi.stubEnv('API_SINGLE_AUTH', flag);
      const response = await runRoute(
        request(),
        withRep(
          async () => new Response('ok', { headers: { 'Cache-Control': 'public, max-age=60' } }),
        ),
      );

      expect(state.getUser).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('ok');
      const device = response.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith(REP_DEVICE_COOKIE + '='));
      expect(device?.split(';')[0]).toBe(
        writesDevice ? REP_DEVICE_COOKIE + '=synthetic-rep' : undefined,
      );
      expect(response.headers.get('cache-control')).toBe(cacheControl);
    },
  );

  it.each([
    { approval: true, status: 200, authenticated: true },
    { approval: true, status: 422, authenticated: true },
    { approval: false, status: 403, authenticated: true },
    { approval: null, status: 503, authenticated: true },
    { approval: true, status: 401, authenticated: false },
  ])(
    'returns rotated cookies and no-store headers with status $status',
    async ({ approval, status, authenticated }) => {
      vi.stubEnv('API_SINGLE_AUTH', 'true');
      state.approval.mockResolvedValue(approval);
      state.getUser.mockImplementation(async (cookies: CookieMethodsServer) => {
        expect(await cookies.getAll()).toContainEqual(
          expect.objectContaining({ name: 'session-test', value: 'expired' }),
        );
        await cookies.setAll?.(
          [{ name: 'session-test', value: 'rotated', options: { path: '/', httpOnly: true } }],
          { 'Cache-Control': 'private, no-store', Expires: '0', Pragma: 'no-cache' },
        );
        return { data: { user: authenticated ? user : null }, error: null };
      });
      const req = request(pathname, 'GET', {
        cookie: 'session-test=expired',
        'x-user-id': 'synthetic-rep',
      });
      const handler = vi.fn(async () => {
        if (status === 422) return fail('test_error', 422);
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('column\nvalue\n'));
            controller.close();
          },
        });
        return new Response(body, {
          headers: { 'Content-Type': 'text/csv', 'Cache-Control': 'public, max-age=60' },
        });
      });

      const response = await runRoute(req, withRep(handler));
      expect(state.getUser).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(response.headers.get('expires')).toBe('0');
      expect(response.headers.get('pragma')).toBe('no-cache');
      const outgoingCookies = response.headers.getSetCookie();
      expect(outgoingCookies).toContain('session-test=rotated; Path=/; HttpOnly');
      const device = outgoingCookies.find((cookie) => cookie.startsWith(REP_DEVICE_COOKIE + '='));
      if (authenticated) {
        expect(device?.split('; ')).toEqual(
          expect.arrayContaining([
            REP_DEVICE_COOKIE + '=synthetic-rep',
            'Path=/',
            'Max-Age=34560000',
            'HttpOnly',
            'SameSite=lax',
          ]),
        );
      } else {
        expect(device).toBeUndefined();
      }
      expect(handler).toHaveBeenCalledTimes(approval && authenticated ? 1 : 0);
      if (status === 503) expect(await response.json()).toEqual({ error: 'approval_unavailable' });
      if (status === 200) {
        expect(response.headers.get('content-type')).toBe('text/csv');
        expect(await response.text()).toBe('column\nvalue\n');
      }
    },
  );
});
