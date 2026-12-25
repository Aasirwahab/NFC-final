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

const lookup = vi.hoisted(() => ({ result: vi.fn(), columns: vi.fn() }));
vi.mock('@/lib/security/origin', () => ({ sameOrigin: () => true }));
vi.mock('@/lib/enrich/email/store', () => ({ emailFinderOn: () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'rep' }) }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => {
    const query = {
      select: (columns: string) => {
        lookup.columns(columns);
        return query;
      },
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

it('checks only directly linked card contacts when deciding whether to show an address', async () => {
  const id = crypto.randomUUID();
  const suggestion = { status: 'found', email: 'ana@example.test', jobId: crypto.randomUUID() };
  for (const contacts of [[], [{ id: 'linked' }]]) {
    lookup.result.mockResolvedValueOnce({
      data: {
        ...suggestion,
        job_id: suggestion.jobId,
        sessions: { prospect_requests: [], card_leads: contacts },
      },
      error: null,
    });
    const response = await GET(
      new Request('http://localhost/api/sessions/' + id + '/email-finder'),
      {
        params: Promise.resolve({ id }),
      },
    );
    expect(lookup.columns).toHaveBeenLastCalledWith(
      expect.stringContaining('card_leads!card_leads_session_id_fkey(id)'),
    );
    expect(await response.json()).toEqual({ suggestion: contacts.length ? null : suggestion });
  }
});
