import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

function worker(disabled = false) {
  const origin = 'https://example.test';
  const page = '/dashboard/capture-static/capture-offline.html',
    js = '/dashboard/capture-static/capture-TEST1234.js';
  const handlers = new Map<string, (event: unknown) => void>();
  const fetch = vi.fn(async () => new Response('fresh'));
  const cache = { match: vi.fn(async () => undefined), put: vi.fn() };
  const caches = {
    keys: async () => ['insignar-capture-old', 'unrelated', 'insignar-capture-current'],
    delete: vi.fn(),
    open: async () => cache,
    match: vi.fn(async () => new Response('neutral')),
  };
  const registration = { unregister: vi.fn() };
  const self = {
    location: { origin },
    registration,
    clients: { claim: vi.fn() },
    skipWaiting: vi.fn(),
    addEventListener: (event: string, fn: (e: unknown) => void) => handlers.set(event, fn),
  };
  runInNewContext(readFileSync('lib/http/capture-worker.js', 'utf8'), {
    URL,
    fetch,
    caches,
    self,
    CAPTURE_BUILD: {
      disabled,
      name: 'insignar-capture-current',
      page,
      files: { [js]: 'js-digest', [page]: 'html-digest' },
    },
  });
  function send(type: string, data?: string) {
    let pending: Promise<void> | undefined;
    handlers.get(type)!({
      data,
      waitUntil: (promise: Promise<void>) => {
        pending = promise;
      },
    });
    return pending;
  }
  function request(path: string, headers = {}, destination = 'document') {
    let result: Promise<Response> | undefined;
    handlers.get('fetch')!({
      request: {
        url: origin + path,
        method: 'GET',
        mode: destination === 'document' ? 'navigate' : 'same-origin',
        destination,
        headers: new Headers(headers),
      },
      respondWith: (r: Promise<Response>) => {
        result = r;
      },
    });
    return result;
  }
  return { send, request, registration, fetch, caches, cache, page, js, self };
}
it('precaches anonymous build files only, serves live documents first and skips API, RSC and prefetch', async () => {
  const w = worker();
  await w.send('install');
  await w.send('activate');
  expect(w.fetch.mock.calls).toEqual(
    [w.js, w.page].map((p) => [
      p,
      expect.objectContaining({
        credentials: 'omit',
        integrity: expect.any(String),
        redirect: 'error',
      }),
    ]),
  );
  expect(w.caches.delete.mock.calls).toEqual([['insignar-capture-old']]);
  for (const path of [
    '/api/sessions',
    '/dashboard?_rsc=abc',
    '/sessions/1/edit',
    '/dashboard/other',
  ])
    expect(w.request(path)).toBeUndefined();
  expect(w.request('/dashboard', { RSC: '1' })).toBeUndefined();
  expect(w.request('/dashboard', { Purpose: 'prefetch' })).toBeUndefined();
  expect(await (await w.request('/dashboard'))?.text()).toBe('fresh');
  expect(w.caches.match).not.toHaveBeenCalled();
  w.fetch.mockRejectedValue(new TypeError('offline'));
  expect(await (await w.request('/dashboard'))?.text()).toBe('neutral');
  expect(await (await w.request(w.js, {}, 'script'))?.text()).toBe('neutral');
  expect(w.cache.put).toHaveBeenCalledTimes(2);
  await w.send('message', 'clear-capture');
  expect(w.caches.delete).toHaveBeenCalledWith('insignar-capture-current');
  expect(w.request('/dashboard')).toBeUndefined();
});
it('fails installation on a missing asset and unregisters when disabled', async () => {
  const broken = worker();
  broken.fetch.mockResolvedValue(new Response('', { status: 404 }));
  await expect(broken.send('install')).rejects.toThrow();
  expect(broken.self.skipWaiting).not.toHaveBeenCalled();
  const w = worker(true);
  await w.send('install');
  await w.send('activate');
  expect(w.fetch).not.toHaveBeenCalled();
  expect(w.registration.unregister).toHaveBeenCalledOnce();
  expect(w.request('/dashboard')).toBeUndefined();
});
it('passes navigation unchanged and never substitutes an offline page on cancellation', async () => {
  const w = worker();
  await w.request('/dashboard');
  expect(w.fetch.mock.calls[0]).toHaveLength(1);
  w.fetch.mockRejectedValue(new DOMException('cancelled', 'AbortError'));
  await expect(w.request('/dashboard')).rejects.toMatchObject({ name: 'AbortError' });
  expect(w.caches.match).not.toHaveBeenCalled();
});
