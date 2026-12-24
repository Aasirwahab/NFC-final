import { afterEach, describe, expect, it, vi } from 'vitest';
import { callMailApi, MailApiError } from '@/lib/http/mail-api';

const request = {
  url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
  method: 'POST' as const,
  headers: { authorization: 'Bearer fake-token' },
  body: 'fake-body',
  timeoutMs: 20,
};

afterEach(() => vi.unstubAllGlobals());

describe('mail API transport', () => {
  it.each([
    'not a URL with fake-token',
    'http://gmail.googleapis.com',
    'https://gmail.googleapis.com.example',
    'https://gmail.googleapis.com:444',
    'https://fake-user:fake-token@gmail.googleapis.com',
  ])('rejects an unsafe URL before fetching (%s)', async (url) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(callMailApi({ ...request, url })).rejects.toMatchObject({
      name: 'MailApiError',
      reason: 'host_not_allowed',
      message: 'not an allowed mail API host',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('accepts only the four mail hosts and disables caching and redirects', async () => {
    const fetch = vi.fn(async () => new Response('{"id":"made-up"}', { status: 202 }));
    vi.stubGlobal('fetch', fetch);
    for (const host of [
      'gmail.googleapis.com',
      'oauth2.googleapis.com',
      'graph.microsoft.com',
      'login.microsoftonline.com',
    ]) {
      const url = 'https://' + host;
      await expect(callMailApi({ ...request, url })).resolves.toEqual({
        status: 202,
        json: { id: 'made-up' },
      });
      expect(fetch).toHaveBeenLastCalledWith(new URL(url), {
        body: request.body,
        headers: request.headers,
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        signal: expect.any(AbortSignal),
      });
    }
  });

  it('fails closed on a redirect response without reading its body', async () => {
    const response = Response.redirect('https://example.invalid/fake-token');
    const body = vi.spyOn(response, 'text');
    const fetch = vi.fn(async () => response);
    vi.stubGlobal('fetch', fetch);
    await expect(callMailApi(request)).rejects.toMatchObject({ reason: 'network' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(body).not.toHaveBeenCalled();
  });

  it('sanitizes transport and response body errors', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('fake-token fake-body'));
    fetch.mockResolvedValueOnce(
      new Response('provider refusal containing fake-body', { status: 400 }),
    );
    vi.stubGlobal('fetch', fetch);
    const error = await callMailApi(request).catch((reason: unknown) => reason);
    expect(error).toEqual(new MailApiError('network', 'network error'));
    expect(error).not.toHaveProperty('cause');
    await expect(callMailApi(request)).resolves.toEqual({ status: 400, json: null });
  });

  it('times out even when only reading the body, with an abort error from fetch', async () => {
    vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => ({
      status: 200,
      text: () =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () =>
            reject(new DOMException('fake-body', 'AbortError')),
          );
        }),
    }));
    await expect(callMailApi(request)).rejects.toMatchObject({
      name: 'MailApiError',
      reason: 'timeout',
    });
  });
});
