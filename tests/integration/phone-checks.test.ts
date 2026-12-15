import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

/** T-058: the phone checks accept every number the app stores (23514 became a 503). */

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

async function sessionId() {
  const fixture = await seedFixture(db, { cards: 1 });
  const id = crypto.randomUUID();
  await db.query(`select * from public.register_card($1, $2, $3, $4, 'Rep', null)`, [
    id,
    fixture.codes[0],
    fixture.eventId,
    fixture.userId,
  ]);
  return id;
}

async function insertRequest(session: string, channel: string, contact: string) {
  const kind = channel === 'call' ? 'call' : 'details';
  return db.query(
    `insert into public.prospect_requests
       (session_id, kind, channel, contact_value, consent_version, requester_token_hash)
     values ($1, $2, $3, $4, 'v1', $5)`,
    [session, kind, channel, contact, 'a'.repeat(64)],
  );
}

describe('prospect_requests contact check', () => {
  it.each(['+442071234567', '+14155550132', '33612345678'])(
    'accepts %s for a call request',
    async (phone) => {
      const session = await sessionId();
      await expect(insertRequest(session, 'call', phone)).resolves.toBeDefined();
    },
  );

  it('accepts international E.164 and rejects malformed message numbers', async () => {
    for (const channel of ['text', 'whatsapp']) {
      const session = await sessionId();
      await expect(insertRequest(session, channel, '+971501234567')).resolves.toBeDefined();
      for (const invalid of [
        '971501234567',
        '+0123456789',
        '+123456',
        '+1234567890123456',
        '+442071234567',
      ]) {
        await expect(insertRequest(await sessionId(), channel, invalid)).rejects.toThrow(
          /prospect_requests_contact_format|check/,
        );
      }
    }
  });

  it('still accepts a UK mobile for text and refuses junk for a call', async () => {
    const session = await sessionId();
    await expect(insertRequest(session, 'text', '+447700900123')).resolves.toBeDefined();
    const other = await sessionId();
    await expect(insertRequest(other, 'call', '12345')).rejects.toThrow();
  });

  it('leaves exactly one contact-format check', async () => {
    const { rows } = await db.query<{ conname: string }>(
      `select conname from pg_constraint
       where conrelid = 'public.prospect_requests'::regclass and contype = 'c'
         and pg_get_constraintdef(oid) like '%contact_value ~%'`,
    );
    expect(rows.map((r) => r.conname)).toEqual(['prospect_requests_contact_format']);
  });
});

describe('card_leads phone check', () => {
  it('accepts an international number', async () => {
    const { userId, codes } = await seedFixture(db, { cards: 1 });
    const { rows } = await db.query<{ id: string }>('select id from public.cards where code = $1', [
      codes[0],
    ]);
    await expect(
      db.query(
        `insert into public.card_leads(user_id, card_id, name, email, phone, card_unverified, consent_version)
         values ($1, $2, 'Tom', 'tom@example.com', '+14155550132', true, 'v1')`,
        [userId, rows[0]!.id],
      ),
    ).resolves.toBeDefined();
  });
});
