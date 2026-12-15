import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

/** T-060: the showcase tables apply, check their inputs, and are owner-only. */

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const user = async () => (await seedFixture(db, { cards: 1 })).userId;

const insert = (userId: string, kind: string, title: string | null, url: string, extra = '') =>
  db.query(
    `insert into public.showcase_items (user_id, kind, title, url ${extra ? ', takeaway' : ''})
     values ($1, $2, $3, $4 ${extra ? ', $5' : ''})`,
    extra ? [userId, kind, title, url, extra] : [userId, kind, title, url],
  );

describe('showcase_items checks', () => {
  it('accepts each kind with an https url', async () => {
    const id = await user();
    await insert(id, 'video', 'Demo', 'https://youtu.be/abc');
    await insert(id, 'link', 'Case study', 'http://example.com/x');
    await insert(
      id,
      'document',
      'Spec',
      'https://x.supabase.co/storage/v1/object/public/showcase/a.pdf',
    );
    await insert(
      id,
      'photo',
      null,
      'https://x.supabase.co/storage/v1/object/public/showcase/a.jpg',
    );
  });

  it('refuses a non-web url, an over-long url, a bad kind and a missing title', async () => {
    const id = await user();
    await expect(insert(id, 'link', 'x', 'javascript:alert(1)')).rejects.toThrow(/check/);
    await expect(insert(id, 'link', 'x', 'ftp://example.com')).rejects.toThrow(/check/);
    await expect(
      insert(id, 'link', 'x', `https://example.com/${'a'.repeat(2048)}`),
    ).rejects.toThrow(/check/);
    await expect(insert(id, 'audio', 'x', 'https://example.com')).rejects.toThrow(/check/);
    await expect(insert(id, 'video', null, 'https://example.com')).rejects.toThrow(
      /title_needed|check/,
    );
    await expect(insert(id, 'link', 'x'.repeat(121), 'https://example.com')).rejects.toThrow(
      /check/,
    );
    await expect(insert(id, 'link', 'x', 'https://example.com', 'y'.repeat(161))).rejects.toThrow(
      /check/,
    );
  });

  it('allows at most 6 items per rep, and another rep is unaffected', async () => {
    const id = await user();
    for (let i = 0; i < 6; i++) await insert(id, 'link', `L${i}`, 'https://example.com/' + i);
    await expect(insert(id, 'link', 'seventh', 'https://example.com/7')).rejects.toThrow(
      /showcase_full/,
    );
    await expect(
      insert(await user(), 'link', 'first', 'https://example.com/1'),
    ).resolves.toBeDefined();
  });

  it('is removed with the rep', async () => {
    const id = await user();
    await insert(id, 'link', 'x', 'https://example.com');
    await db.query(`delete from public.profiles where id = $1`, [id]);
    const left = await db.query(`select 1 from public.showcase_items where user_id = $1`, [id]);
    expect(left.rows).toHaveLength(0);
  });
});

describe('API role privileges', () => {
  it('refuses a browser client outright (no grants by default)', async () => {
    await db.exec('set role authenticated');
    try {
      await expect(db.query(`select 1 from public.showcase_items`)).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await db.exec('reset role');
    }
  });
});

describe('showcase_quote', () => {
  it('is one per rep, 1..400 characters, with short name/role/company', async () => {
    const id = await user();
    await db.query(
      `insert into public.showcase_quote (user_id, quote, name) values ($1, 'Great', 'Sam')`,
      [id],
    );
    await expect(
      db.query(`insert into public.showcase_quote (user_id, quote) values ($1, 'again')`, [id]),
    ).rejects.toThrow(/duplicate|unique|pkey/);
    const other = await user();
    await expect(
      db.query(`insert into public.showcase_quote (user_id, quote) values ($1, $2)`, [
        other,
        'x'.repeat(401),
      ]),
    ).rejects.toThrow(/check/);
    await expect(
      db.query(`insert into public.showcase_quote (user_id, quote) values ($1, '')`, [other]),
    ).rejects.toThrow(/check/);
    await expect(
      db.query(
        `insert into public.showcase_quote (user_id, quote, company) values ($1, 'ok', $2)`,
        [other, 'c'.repeat(81)],
      ),
    ).rejects.toThrow(/check/);
  });
});

describe('row level security', () => {
  // This repo revokes table privileges from the API roles by default (20261204090000),
  // so a browser client is refused outright. The owner-only policies are the backstop
  // if a grant is ever added; these tests grant temporarily to prove the policies work.
  beforeAll(async () => {
    await db.exec(
      `grant select, insert, update, delete on public.showcase_items, public.showcase_quote to authenticated, anon`,
    );
  });
  afterAll(async () => {
    await db.exec(
      `revoke all on public.showcase_items, public.showcase_quote from authenticated, anon`,
    );
  });

  async function asRole<T>(
    role: 'anon' | 'authenticated',
    sub: string | null,
    run: () => Promise<T>,
  ) {
    await db.exec(`set role ${role}`);
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [sub ?? '']);
    try {
      return await run();
    } finally {
      await db.exec('reset role');
      await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
    }
  }

  it('lets the owner read and write their own rows and nobody else’s', async () => {
    const a = await user();
    const b = await user();
    await insert(a, 'link', 'A item', 'https://example.com/a');
    await db.query(`insert into public.showcase_quote (user_id, quote) values ($1, 'A quote')`, [
      a,
    ]);
    await insert(b, 'link', 'B item', 'https://example.com/b');

    const seen = await asRole('authenticated', a, async () => ({
      items: (await db.query<{ title: string }>(`select title from public.showcase_items`)).rows,
      quote: (await db.query(`select 1 from public.showcase_quote`)).rows,
    }));
    expect(seen.items.map((r) => r.title)).toEqual(['A item']);
    expect(seen.quote).toHaveLength(1);

    // A cannot insert as B, nor touch B's row.
    await asRole('authenticated', a, async () => {
      await expect(insert(b, 'link', 'forged', 'https://example.com/f')).rejects.toThrow(
        /row-level security/,
      );
      const upd = await db.query(
        `update public.showcase_items set title = 'hacked' where user_id = $1`,
        [b],
      );
      expect(upd.affectedRows).toBe(0);
      const del = await db.query(`delete from public.showcase_items where user_id = $1`, [b]);
      expect(del.affectedRows).toBe(0);
    });
    const still = await db.query(`select title from public.showcase_items where user_id = $1`, [b]);
    expect(still.rows).toEqual([{ title: 'B item' }]);

    // The owner can edit their own.
    await asRole('authenticated', a, async () => {
      const upd = await db.query(
        `update public.showcase_items set title = 'Renamed' where user_id = $1`,
        [a],
      );
      expect(upd.affectedRows).toBe(1);
    });
  });

  it('shows anonymous visitors nothing (the server reads with the service role)', async () => {
    const a = await user();
    await insert(a, 'link', 'Hidden', 'https://example.com/h');
    await db.query(`insert into public.showcase_quote (user_id, quote) values ($1, 'Hidden')`, [a]);
    await asRole('anon', null, async () => {
      expect((await db.query(`select 1 from public.showcase_items`)).rows).toHaveLength(0);
      expect((await db.query(`select 1 from public.showcase_quote`)).rows).toHaveLength(0);
      await expect(insert(a, 'link', 'x', 'https://example.com')).rejects.toThrow(
        /row-level security/,
      );
    });
  });
});
