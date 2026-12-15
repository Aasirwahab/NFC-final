import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { checkBookingLink } = await import('@/lib/booking/check');
const { safeFetch } = await import('@/lib/http/safe-fetch');
const { isOwnHost } = await import('@/lib/booking/link');

describe('checkBookingLink', () => {
  const link = 'https://cal.com/someone/15min';

  it('reports a calendar that does not exist', async () => {
    expect(await checkBookingLink(link, async () => ({ status: 404 }))).toBe('missing');
    expect(await checkBookingLink(link, async () => ({ status: 410 }))).toBe('missing');
  });

  it('accepts a working calendar', async () => {
    expect(await checkBookingLink(link, async () => ({ status: 200 }))).toBe('ok');
  });

  it('rejects a link that redirects to this app, and accepts one that stays elsewhere', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.insignar.example');
    try {
      expect(
        await checkBookingLink('https://short.example/x', async () => ({
          status: 200,
          url: 'https://app.insignar.example/c/ABCDEFGH',
        })),
      ).toBe('own');
      expect(
        await checkBookingLink('https://short.example/x', async () => ({
          status: 200,
          url: 'https://calendly.com/zaid',
        })),
      ).toBe('ok');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('rejects an own-host hop in the middle of a redirect chain', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.insignar.example');
    try {
      const hops = [
        'https://short.example/x',
        'https://app.insignar.example/go',
        'https://calendly.com/zaid',
      ];
      const fetchImpl = vi.fn(async (url: string) => {
        const next = hops[hops.indexOf(url) + 1];
        return next
          ? new Response(null, { status: 302, headers: { location: next } })
          : new Response('<p>ok</p>', { status: 200, headers: { 'content-type': 'text/html' } });
      });
      const probe = (u: string) => safeFetch(u, { refuseHost: isOwnHost }, fetchImpl as never);
      expect(await checkBookingLink(hops[0]!, probe)).toBe('own');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('never blocks on a timeout or network error', async () => {
    expect(
      await checkBookingLink(link, async () => {
        throw new Error('timeout');
      }),
    ).toBe('unknown');
    expect(await checkBookingLink(link, async () => ({ status: 503 }))).toBe('unknown');
  });
});
