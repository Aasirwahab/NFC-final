import { expect, it, vi } from 'vitest';

const alert = vi.hoisted(() => vi.fn());
vi.mock('@/lib/alert', () => ({ alert }));

it('reports a server error without reading the request or forwarding the message', async () => {
  const { onRequestError } = await import('@/instrumentation');
  await onRequestError(
    new TypeError('private@example.com'),
    { path: '/c/PRIVATE?token=secret', method: 'GET', headers: {} },
    {
      routePath: '/c/[code]',
      routerKind: 'App Router',
      routeType: 'render',
      renderSource: 'server-rendering',
      revalidateReason: undefined,
    },
  );
  expect(alert).toHaveBeenCalledWith('server_crash', {
    class: 'TypeError',
    route: '/c/[code]',
    release: expect.any(String),
    count: 1,
  });
});

vi.mock('@/lib/security/origin', () => ({
  sameOrigin: (request: Request) => request.headers.get('origin') === 'https://app.example',
}));
const limit = vi.hoisted(() => vi.fn());
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: limit,
  clientIp: () => '127.0.0.1',
}));

it('rate-limits browser reports and accepts only a safe class and route', async () => {
  const { POST } = await import('@/app/api/telemetry/crash/route');
  const send = (body: unknown) =>
    POST(
      new Request('https://app.example/api/telemetry/crash', {
        method: 'POST',
        headers: { origin: 'https://app.example' },
        body: JSON.stringify(body),
      }),
    );
  alert.mockClear();
  limit.mockResolvedValueOnce({ allowed: false }).mockResolvedValue({ allowed: true });
  expect((await send({ route: '/c/[code]' })).status).toBe(429);
  expect((await send({ route: '/c/private-code' })).status).toBe(400);
  expect(
    (await send({ class: 'a@b.example', route: '/c/[code]', body: 'private note' })).status,
  ).toBe(204);
  expect(alert).toHaveBeenCalledExactlyOnceWith('browser_crash', {
    class: 'Error',
    route: '/c/[code]',
    release: expect.any(String),
    count: 1,
  });
});

it('drops the URL and body from caught rep errors and tolerates a broken alert sink', async () => {
  const { reportRepRouteCrash } = await import('@/lib/crash-report');
  alert.mockClear();
  alert.mockImplementationOnce(() => {
    throw new Error('sink offline');
  });
  await expect(
    reportRepRouteCrash(
      new RangeError('customer note'),
      new Request(
        'https://app.example/api/sessions/11111111-1111-4111-8111-111111111111?token=secret',
      ),
    ),
  ).resolves.toBeUndefined();
  expect(alert).toHaveBeenCalledExactlyOnceWith('server_crash', {
    class: 'RangeError',
    route: '/api/sessions/[id]/[...action]',
    release: expect.any(String),
    count: 1,
  });
});

it('reports a browser error once without sending the prospect URL or error message', async () => {
  const target = new EventTarget();
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('window', target);
  vi.stubGlobal('location', { pathname: '/c/PRIVATE-CODE' });
  vi.stubGlobal('fetch', send);
  try {
    await import('@/instrumentation-client');
    const error = new TypeError('private customer note');
    target.dispatchEvent(Object.assign(new Event('error'), { error: null }));
    target.dispatchEvent(Object.assign(new Event('error'), { error }));
    target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: error }));
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '/api/telemetry/crash',
      expect.objectContaining({
        body: JSON.stringify({ class: 'TypeError', route: '/c/[code]' }),
        referrerPolicy: 'no-referrer',
      }),
    );
    target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'first' }));
    target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'second' }));
    Object.assign(location, { pathname: '/people' });
    target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'first' }));
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls.slice(1).map(([, init]) => JSON.parse(init.body))).toEqual([
      { class: 'Error', route: '/c/[code]' },
      { class: 'Error', route: '/people' },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
