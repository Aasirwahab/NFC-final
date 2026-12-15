import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  rep: { userId: 'rep-1' } as { userId: string } | null,
  tables: {} as Record<string, Row[]>,
}));

// An in-memory query builder that really applies eq / is / in, order and range, and
// caps every response at 1,000 rows like the API, so isolation, ordering and paging
// are proven by the data returned, not by the calls made.
const MAX_ROWS = 1000;
function builder(table: string) {
  let rows = [...(state.tables[table] ?? [])];
  const sorts: { c: string; asc: boolean }[] = [];
  let window: [number, number] | null = null;
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), b);
  b.is = (c: string, v: unknown) => ((rows = rows.filter((r) => (r[c] ?? null) === v)), b);
  b.in = (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), b);
  b.order = (c: string, o?: { ascending?: boolean }) => (
    sorts.push({ c, asc: o?.ascending ?? true }),
    b
  );
  b.range = (from: number, to: number) => ((window = [from, to]), b);
  b.then = (resolve: (r: unknown) => unknown) => {
    const sorted = [...rows].sort((x, y) => {
      for (const { c, asc } of sorts) {
        const [p, q] = [x[c] as string | number, y[c] as string | number];
        if (p !== q) return (p < q ? -1 : 1) * (asc ? 1 : -1);
      }
      return 0;
    });
    const [from, to] = window ?? [0, MAX_ROWS - 1];
    const page = sorted.slice(from, Math.min(to + 1, from + MAX_ROWS));
    return Promise.resolve({ data: page, error: null }).then(resolve);
  };
  return b;
}
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ from: builder }) }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => state.rep }));

import { GET } from '@/app/api/leads/export/route';

const base = {
  problems: [],
  status: 'active',
  erasure_requested_at: null,
  registered_at: '2026-12-01T00:00:00Z',
};

beforeEach(() => {
  state.rep = { userId: 'rep-1' };
  state.tables = {
    sessions: [
      { ...base, id: 's1', user_id: 'rep-1', prospect_name: 'WithEvent', events: { name: 'Expo' } },
      { ...base, id: 's2', user_id: 'rep-1', prospect_name: 'NoEvent', events: null },
      { ...base, id: 's3', user_id: 'rep-2', prospect_name: 'OtherRep', events: null },
      { ...base, id: 's4', user_id: 'rep-1', prospect_name: 'Erased', erasure_requested_at: 'x' },
      { ...base, id: 's5', user_id: 'rep-1', prospect_name: 'Voided', status: 'voided' },
      {
        ...base,
        id: 's6',
        user_id: 'rep-1',
        prospect_name: 'DetailsRemoved',
        cards: { prospect_details_removed: true },
      },
    ],
    bookings: [{ session_id: 's1', status: 'confirmed' }],
    prospect_requests: [
      { session_id: 's1', status: 'open', channel: 'call', kind: 'call', created_at: 'T2' },
      { session_id: 's1', status: 'done', channel: 'email', kind: 'details', created_at: 'T1' },
    ],
  };
});

describe('GET /api/leads/export', () => {
  it('requires a signed-in rep', async () => {
    state.rep = null;
    expect((await GET(new Request('https://x.test/api/leads/export'))).status).toBe(401);
  });

  it('exports only the rep’s own live leads, with and without an event', async () => {
    const res = await GET(new Request('https://x.test/api/leads/export'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-disposition')).toMatch(
      /^attachment; filename="leads-all-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const csv = await res.text();
    expect(csv).toContain('WithEvent');
    expect(csv).toContain('NoEvent');
    expect(csv).not.toContain('OtherRep');
    expect(csv).not.toContain('Erased');
    expect(csv).not.toContain('Voided');
    expect(csv).not.toContain('DetailsRemoved');
    const withEvent = csv.split('\r\n').find((l) => l.includes('WithEvent'))!;
    expect(withEvent).toContain(',yes,');
    expect(withEvent).toContain('Expo');
    expect(withEvent).toContain('call call T2');
  });

  it('returns every lead, booking and request when there are more than one page of each', async () => {
    const n = 2300;
    state.tables = {
      sessions: Array.from({ length: n }, (_, i) => ({
        ...base,
        id: `s${String(i).padStart(5, '0')}`,
        user_id: 'rep-1',
        event_sequence_number: i % 7,
        prospect_name: `P${i}`,
        events: null,
      })),
      // One booking and one request per session: each table spans three pages.
      bookings: Array.from({ length: n }, (_, i) => ({
        id: `b${String(i).padStart(5, '0')}`,
        session_id: `s${String(i).padStart(5, '0')}`,
        status: 'confirmed',
      })),
      prospect_requests: Array.from({ length: n }, (_, i) => ({
        id: `r${i}`,
        session_id: `s${String(i).padStart(5, '0')}`,
        status: 'open',
        channel: 'email',
        kind: 'details',
        best_time: null,
        created_at: 'T1',
        contact_value: `p${i}@example.test`,
      })),
    };
    const csv = await (await GET(new Request('https://x.test/api/leads/export'))).text();
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(n + 1);
    expect(new Set(lines.slice(1).map((l) => l.split(',')[2])).size).toBe(n);
    expect(lines.slice(1).every((l) => l.includes(',yes,'))).toBe(true);
    expect(lines.slice(1).every((l) => l.includes('email details T1'))).toBe(true);
    // Every lead keeps its own request contact across pages and id chunks.
    expect(new Set(lines.slice(1).map((l) => l.split(',').at(-1))).size).toBe(n);
  });
});
