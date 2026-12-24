import { expect, it, vi } from 'vitest';
import { GET } from '@/app/api/sessions/[id]/email-finder/route';
import { foundEmailDraft } from '@/lib/enrich/email/review';

it('opens a manual draft with the source, privacy notice and a way to stop', () => {
  const link = new URL(foundEmailDraft('sarah.lee@acme.test'));
  expect(link.protocol).toBe('mailto:');
  expect(link.pathname).toBe('sarah.lee@acme.test');
  expect(link.searchParams.get('body')).toContain('Anymail Finder');
  expect(link.searchParams.get('body')).toContain('reply and let me know');
  expect(link.searchParams.get('body')).toContain('https://insignar.com/privacy');
});

const lookup = vi.hoisted(() => ({ result: vi.fn() }));
vi.mock('@/lib/security/origin', () => ({ sameOrigin: () => true }));
vi.mock('@/lib/enrich/email/store', () => ({ emailFinderOn: () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'rep' }) }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => {
    const query = {
      select: () => query,
      eq: () => query,
      is: () => query,
      limit: () => query,
      maybeSingle: lookup.result,
    };
    return { from: () => query };
  },
}));

it('reports a failed job as unavailable instead of saying no address exists', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  lookup.result.mockResolvedValue({
    data: { status: 'queued', jobs: { status: 'dead' } },
    error: null,
  });
  const response = await GET(new Request('http://localhost/api/sessions/' + id + '/email-finder'), {
    params: Promise.resolve({ id }),
  });
  expect(await response.json()).toEqual({ suggestion: { status: 'unavailable' } });
});
