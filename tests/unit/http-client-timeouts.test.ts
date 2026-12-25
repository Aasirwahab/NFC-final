import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, apiSend, apiUpload, NetworkError } from '@/lib/http/client';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A fetch that never answers, but honours an abort like the real one. */
function hangingFetch() {
  return vi.fn(
    (_path: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      }),
  );
}

describe('apiSend and apiUpload deadlines', () => {
  it('gives up on a call that never answers, as a timed-out NetworkError', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const result = apiSend('/api/x', 'PATCH', {}, { timeoutMs: 15_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    const error = await result;
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).timedOut).toBe(true);
  });

  it('applies the deadline to an upload too', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const result = apiUpload('/api/up', new Blob(['x']), { timeoutMs: 30_000 }).catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(30_001);
    expect(await result).toBeInstanceOf(NetworkError);
  });

  it('turns a dropped connection (fetch TypeError) into a NetworkError, not a timeout', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const error = await apiSend('/api/x', 'PATCH', {}, { timeoutMs: 15_000 }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).timedOut).toBe(false);
  });

  it('lets a server answer through untouched, and clears its timer', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400 }),
      ),
    );
    const error = await apiSend('/api/x', 'PATCH', {}, { timeoutMs: 15_000 }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves caller cancellation', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const controller = new AbortController();
    const result = apiSend('/api/x', 'POST', {}, { signal: controller.signal }).catch(
      (e: unknown) => e,
    );
    controller.abort();
    const error = await result;
    expect(error).toMatchObject({ name: 'AbortError' });
  });

  it('adds the default deadline signal when none is asked for', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await apiSend('/api/x', 'POST', {});
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('apiGet deadline', () => {
  it('gives up on a read that never answers, 20s by default', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const result = apiGet('/api/x').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    const error = await result;
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).timedOut).toBe(true);
  });

  it('takes a caller deadline and wraps cancel', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const quick = apiGet('/api/x', { timeoutMs: 3_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(3_001);
    expect(await quick).toBeInstanceOf(NetworkError);

    const controller = new AbortController();
    const cancelled = apiGet('/api/x', { signal: controller.signal }).catch((e: unknown) => e);
    controller.abort();
    expect(await cancelled).toMatchObject({ name: 'AbortError' });
  });

  it('still returns the body, and throws ApiError on a non-2xx', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
    );
    expect(await apiGet('/api/x')).toEqual({ ok: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
    expect(await apiGet('/api/x').catch((e: unknown) => e)).toBeInstanceOf(ApiError);
  });
});

describe('default deadlines', () => {
  it('apiSend gives up after 20s by default', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const result = apiSend('/api/x', 'POST', {}).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(19_999);
    await vi.advanceTimersByTimeAsync(2);
    const error = await result;
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).timedOut).toBe(true);
  });

  it('apiUpload waits past 20s and gives up after 60s by default', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    let settled = false;
    const result = apiUpload('/api/up', new Blob(['x'])).catch((e: unknown) => {
      settled = true;
      return e;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(await result).toBeInstanceOf(NetworkError);
  });

  it('a caller timeout still wins over the default', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const result = apiSend('/api/x', 'POST', {}, { timeoutMs: 1_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(await result).toBeInstanceOf(NetworkError);
  });
});

it.each([
  ['AbortError', false],
  ['TimeoutError', true],
] as const)('wraps a fetch %s even without a deadline', async (name, timedOut) => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('failed', name)));
  await expect(apiGet('/api/x', { timeoutMs: undefined })).rejects.toMatchObject({
    name: 'NetworkError',
    timedOut,
  });
});

it.each([apiSend, apiUpload])(
  'wraps a connection failure while reading an error response (%#)',
  async (send) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              start: (controller) => controller.error(new TypeError('connection closed')),
            }),
            { status: 503 },
          ),
      ),
    );
    const request =
      send === apiSend ? apiSend('/api/x', 'POST', {}) : apiUpload('/api/x', new Blob());
    await expect(request).rejects.toMatchObject({ name: 'NetworkError', timedOut: false });
  },
);

it('a read sends the headers it is given', async () => {
  const fetch = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetch);
  await apiGet('/api/x', { headers: { 'x-owner': 'rep' } });
  expect(fetch).toHaveBeenCalledWith(
    '/api/x',
    expect.objectContaining({ headers: { 'x-owner': 'rep' } }),
  );
});
