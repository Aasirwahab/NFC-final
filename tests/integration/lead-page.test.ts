import { afterAll, beforeAll, expect, it } from 'vitest';
import { offerSchema } from '@/lib/domain/offer';
import { chooseOffer } from '@/lib/landing/offer';
import { draftForChannel } from '@/lib/followup/draft';
import { composeDraft } from '@/lib/autopilot/message';
import type { Facts } from '@/lib/autopilot/types';
import { offerCases, offerEntries } from '../helpers/offer-cases';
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

it('uses the same offer on the page, composer and Autopilot', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const entries = offerEntries.map((entry) => offerSchema.parse(entry));
  for (const entry of entries) {
    await db.query(
      'insert into playbook_entries(user_id, problem, headline, is_default) values ($1,$2,$3,$4)',
      [userId, entry.problem, entry.headline, entry.is_default],
    );
  }
  const id = crypto.randomUUID();
  await db.query('select create_rep_lead($1,$2,now())', [id, userId]);
  for (const { topics, typed, headline } of offerCases) {
    await db.query('update sessions set problems=$2, custom_problems=$3 where id=$1', [
      id,
      topics,
      typed,
    ]);
    const {
      rows: [data],
    } = await db.query<{ offer: ReturnType<typeof chooseOffer>; facts: Facts }>(
      "select lead_followup_offer($1,$2) as offer, autopilot_facts($1,$2,'first') as facts",
      [id, userId],
    );
    const page = chooseOffer(entries, topics, typed);
    expect(page?.headline ?? null, JSON.stringify({ topics, typed })).toBe(headline);
    expect(data!.offer).toEqual(page);
    expect(data!.facts.offer).toEqual(page);
    if (headline && data!.offer) {
      const draft = draftForChannel('email', {
        offer: data!.offer,
        eventName: data!.facts.event_name,
        prospectName: null,
        repFullName: data!.facts.rep!.full_name ?? '',
        businessName: null,
        problem: null,
      });
      expect(draft?.text).toContain(headline);
      expect(composeDraft('first', data!.facts)).toEqual({
        subject: draft?.subject,
        body: draft?.text,
      });
    } else {
      expect(composeDraft('first', data!.facts).body).not.toContain('The default offer');
    }
  }
});

it.each(['void', 'remove'] as const)('%s changes the lead page card itself', async (action) => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = crypto.randomUUID();
  await db.query('select create_rep_lead($1,$2,now())', [id, userId]);
  await db.query('select save_session_details($1,$2,$3,false)', [
    id,
    userId,
    JSON.stringify({ prospect_name: 'Sam Example', problems: ['Hiring'] }),
  ]);
  await db.query('select ensure_lead_page($1,$2)', [id, userId]);
  const card = async () =>
    (
      await db.query(
        'select status, prospect_details_removed from cards where lead_page_session_id=$1',
        [id],
      )
    ).rows[0];
  if (action === 'void') {
    await db.query('select void_session($1,$2)', [id, userId]);
    expect(await card()).toMatchObject({ status: 'voided' });
  } else {
    await db.query("select prospect_remove_session($1,$2,'first_visit')", [id, userId]);
    expect(await card()).toMatchObject({ prospect_details_removed: true });
    await db.query(
      'select restore_prospect_removal(id, $2) from prospect_removals where session_id=$1',
      [id, userId],
    );
    expect(await card()).toMatchObject({ prospect_details_removed: false });
  }
});
