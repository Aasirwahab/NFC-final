import { describe, expect, it } from 'vitest';
import { inviteByEmail } from '@/lib/ops/access';
import type { SupabaseClient } from '@supabase/supabase-js';

type Row = { id: string; email: string; approved_at: string | null };

/** A fake early_access_requests table whose rows can appear between calls. */
function fakeDb(opts: { onFirstUpdate?: (rows: Row[]) => void; insertFails?: boolean }) {
  const rows: Row[] = [];
  let updates = 0;
  const db = {
    from: () => ({
      update: (values: { approved_at: string | null }) => {
        let email = '';
        const chain = {
          eq: (_c: string, v: string) => ((email = v), chain),
          is: () => chain,
          select: async () => {
            updates += 1;
            const hit = rows.filter((r) => r.email === email && !r.approved_at);
            // The row a racing request creates lands right after this first update ran.
            const out = hit.map((r) => ({ id: r.id, email: r.email }));
            for (const r of hit) r.approved_at = values.approved_at;
            if (updates === 1) opts.onFirstUpdate?.(rows);
            return { data: out, error: null };
          },
        };
        return chain;
      },
      select: () => ({
        eq: (_c: string, v: string) => ({
          limit: async () => ({ data: rows.filter((r) => r.email === v), error: null }),
        }),
      }),
      insert: () => ({
        select: () => ({
          single: async () =>
            opts.insertFails
              ? { data: null, error: { message: 'duplicate key' } }
              : { data: { id: 'new' }, error: null },
        }),
      }),
    }),
  } as unknown as SupabaseClient;
  return { db, rows };
}

describe('inviteByEmail races', () => {
  it('approves, and reports a change, when a pending request appears after the first update', async () => {
    const { db, rows } = fakeDb({
      insertFails: true,
      onFirstUpdate: (r) => r.push({ id: 'racer', email: 'a@x.co', approved_at: null }),
    });
    const result = await inviteByEmail(db, { name: 'A', email: 'a@x.co' }, 'staff@x.co');
    expect(result).toEqual({ id: 'racer', email: 'a@x.co', changed: true });
    expect(rows[0]!.approved_at).not.toBeNull();
  });

  it('reports no change for a row that is already approved', async () => {
    // Seed through the race hook: an approved row exists, so nothing is waiting.
    const seeded = fakeDb({ insertFails: true });
    seeded.rows.push({ id: 'old', email: 'a@x.co', approved_at: '2026-12-01' });
    const result = await inviteByEmail(seeded.db, { name: 'A', email: 'a@x.co' }, 'staff@x.co');
    expect(result).toEqual({ id: 'old', email: 'a@x.co', changed: false });
  });
});
