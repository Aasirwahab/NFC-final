import { expect, it, vi } from 'vitest';
import { listProspectRequests } from '@/lib/db/requests';

const from = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ from }) }));

it('keeps a request in the rep inbox after booking until the request is closed', async () => {
  const request = {
    id: 'request-1',
    status: 'open',
    kind: 'details',
    channel: 'email',
    contact_value: 'visitor@example.com',
    best_time: null,
  };
  const session = {
    id: 'session-1',
    status: 'active',
    user_id: 'rep-1',
    prospect_name: 'Visitor',
    cards: { code: 'ABCDEFGH' } as { code: string } | null,
    digital: null as { code: string } | null,
    events: { name: 'Expo' },
    bookings: [] as { status: string }[],
    prospect_requests: [request],
  };
  from.mockImplementation((table: string) => {
    const filters = new Map<string, string>();
    return {
      select(columns: string) {
        if (table === 'sessions')
          expect(columns).toContain('digital:cards!cards_lead_page_session_id_fkey(code)');
        return this;
      },
      eq(column: string, value: string) {
        filters.set(column, value);
        return this;
      },
      is() {
        return this;
      },
      order() {
        return this;
      },
      maybeSingle() {
        return this;
      },
      async throwOnError() {
        if (table !== 'sessions') return { data: null };
        const visible =
          session.user_id === filters.get('user_id') &&
          session.status === filters.get('status') &&
          request.status === filters.get('prospect_requests.status');
        return { data: visible ? [session] : [] };
      },
    };
  });

  const inbox = () => listProspectRequests('rep-1');
  expect(await inbox()).toMatchObject([{ id: request.id, pagePath: '/c/ABCDEFGH' }]);
  session.cards = null;
  session.digital = { code: 'A'.repeat(32) };
  expect(await inbox()).toMatchObject([{ id: request.id, pagePath: '/c/' + session.digital.code }]);
  session.bookings.push({ status: 'confirmed' });
  expect(await inbox()).toMatchObject([{ id: request.id }]);
  expect(await listProspectRequests('other-rep')).toEqual([]);
  for (const status of ['done', 'withdrawn']) {
    request.status = status;
    expect(await inbox()).toEqual([]);
  }
});
