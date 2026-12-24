import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => db?.close());

it('issues only one durable page for a saved lead, keeps physical stock and supports removal', async () => {
  const { userId, codes } = await seedFixture(db, { cards: 1 });
  const id = crypto.randomUUID();
  const issue = async (owner = userId) =>
    (await db.query<{ code: string | null }>('select ensure_lead_page($1,$2) as code', [id, owner]))
      .rows[0];
  await db.query('select create_rep_lead($1,$2,now())', [id, userId]);
  expect(await issue()).toEqual({ code: null });
  const stock = (await db.query('select * from ops_card_stock()')).rows;

  await db.query('select save_captured_details($1,$2,$3,false,0,$4)', [
    id,
    userId,
    JSON.stringify({ prospect_name: 'Sam Example', problems: ['Hiring'] }),
    crypto.randomUUID(),
  ]);
  expect(await issue(crypto.randomUUID())).toEqual({ code: null });
  const [first, second] = await Promise.all([issue(), issue()]);
  const code = first?.code;
  expect(code).toMatch(/^[A-F0-9]{32}$/);
  expect(second).toEqual(first);
  expect((await db.query('select * from ops_card_stock()')).rows).toEqual(stock);
  expect(
    (
      await db.query('select lead_page_session_id, screen_issued_at from cards where code=$1', [
        code,
      ])
    ).rows,
  ).toEqual([{ lead_page_session_id: id, screen_issued_at: null }]);

  await db.query('select record_prospect_view($1)', [id]);
  await db.query('select connect_lead_card($1,$2,$3)', [id, userId, codes[0]]);
  expect(await issue()).toEqual({ code });
  expect((await db.query('select card_id from sessions where id=$1', [id])).rows[0]).toEqual({
    card_id: expect.any(String),
  });
  expect(
    (await db.query('select prospect_remove_session($1,$2,$3)', [id, userId, 'answers'])).rows,
  ).toEqual([{ prospect_remove_session: true }]);
  expect(await issue()).toEqual({ code: null });
  expect(
    (
      await db.query('select lead_page, lead_page_session_id, status from cards where code=$1', [
        code,
      ])
    ).rows,
  ).toEqual([{ lead_page: true, lead_page_session_id: null, status: 'voided' }]);
});

it('saves contact through a card-free page and honours the same first-visit removal proof', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = crypto.randomUUID();
  await db.query('select create_rep_lead($1,$2,now())', [id, userId]);
  await db.query('select save_captured_details($1,$2,$3,false,0,$4)', [
    id,
    userId,
    JSON.stringify({ prospect_name: 'Sam Example' }),
    crypto.randomUUID(),
  ]);
  const {
    rows: [page],
  } = await db.query<{ code: string }>('select ensure_lead_page($1,$2) as code', [id, userId]);
  const contact = await db.query(
    "select save_page_contact($1,$2,$3,'answer',null,null,false,'sam@example.test','test',false,null,'email',null,null) as result",
    [page?.code, userId, id],
  );
  expect(contact.rows[0]).toEqual({ result: { status: 'saved', consent_at: expect.any(String) } });
  expect(
    (await db.query("select prospect_remove_session($1,$2,'first_visit') as pending", [id, userId]))
      .rows,
  ).toEqual([{ pending: true }]);
  expect((await db.query('select ensure_lead_page($1,$2) as code', [id, userId])).rows).toEqual([
    { code: null },
  ]);
});
