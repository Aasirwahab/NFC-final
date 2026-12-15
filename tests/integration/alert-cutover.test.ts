import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createTestDb, seedFixture } from './harness';

it('backfills old worker events by their occurrence, including an open request created before its consent timestamp', async () => {
  const db = await createTestDb('20261209094500');
  try {
    const { userId, eventId, codes } = await seedFixture(db, { cards: 3 });
    const alertTimes = ['2026-12-02T10:00:00Z', '2026-12-02T09:00:00Z', '2026-12-01T10:00:00Z'];
    const ids = [];
    for (const [index, occurredAt] of alertTimes.entries()) {
      const sessionId = crypto.randomUUID();
      const requestId = crypto.randomUUID();
      ids.push(requestId);
      await db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
        sessionId,
        codes[index],
        eventId,
        userId,
      ]);
      await db.query(
        `insert into public.prospect_requests
          (id, session_id, kind, channel, contact_value, consent_version, requester_token_hash, created_at, consent_at)
         values ($1, $2, 'call', 'call', '+447700900123', 'v1', repeat('a',64), '2026-12-02 08:00Z', '2026-12-02 09:30Z')`,
        [requestId, sessionId],
      );
      await db.query(
        `insert into public.session_events(session_id, type, occurred_at, meta)
         values ($1, 'request_alert_sent', $2, '{"channel":"call"}')`,
        [sessionId, occurredAt],
      );
    }
    await db.exec(
      readFileSync('supabase/migrations/20261209094500_prospect_request_alert_sent.sql', 'utf8'),
    );
    const { rows } = await db.query<{ id: string; alert_sent_at: Date | null }>(
      'select id, alert_sent_at from public.prospect_requests',
    );
    const stamps = new Map(rows.map((row) => [row.id, row.alert_sent_at?.toISOString() ?? null]));
    expect(ids.map((id) => stamps.get(id))).toEqual([
      '2026-12-02T10:00:00.000Z',
      '2026-12-02T09:00:00.000Z',
      null,
    ]);
  } finally {
    await db.close();
  }
});

it('leaves unalerted open requests for the sweep and stamps closed ones with the cutover', async () => {
  // Every migration before the alert one has run, so the file works in `db push` order.
  const db = await createTestDb('20261209094500');
  try {
    const { userId, eventId, codes } = await seedFixture(db, { cards: 3 });
    const ids: Record<string, string> = {};
    for (const [index, status] of ['open', 'done', 'withdrawn'].entries()) {
      const sessionId = crypto.randomUUID();
      await db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
        sessionId,
        codes[index],
        eventId,
        userId,
      ]);
      const {
        rows: [row],
      } = await db.query<{ id: string }>(
        `insert into public.prospect_requests
          (session_id, kind, channel, contact_value, consent_version, requester_token_hash, status, done_at, created_at, consent_at)
         values ($1, 'call', 'call', '+447700900123', 'v1', repeat('a',64), $2,
                 case when $2 = 'done' then now() end, now() - interval '1 hour', now() - interval '1 hour')
         returning id`,
        [sessionId, status],
      );
      ids[status] = row!.id;
    }
    await db.exec(
      readFileSync('supabase/migrations/20261209094500_prospect_request_alert_sent.sql', 'utf8'),
    );
    const { rows } = await db.query<{ status: string; alert_sent_at: Date | null }>(
      'select status, alert_sent_at from public.prospect_requests order by status',
    );
    expect(rows.map((r) => [r.status, r.alert_sent_at !== null])).toEqual([
      ['done', true],
      ['open', false],
      ['withdrawn', true],
    ]);
    const { rows: queued } = await db.query<{ n: number }>(
      'select public.queue_request_alerts() as n',
    );
    expect(queued[0]!.n).toBe(1);
  } finally {
    await db.close();
  }
});

it('never lets a late tagged event for an older request stamp a newer one on the same session', async () => {
  const db = await createTestDb('20261209094500');
  try {
    const { userId, eventId, codes } = await seedFixture(db, { cards: 1 });
    const sessionId = crypto.randomUUID();
    await db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
      sessionId,
      codes[0],
      eventId,
      userId,
    ]);
    const request = async (status: string, at: string) =>
      (
        await db.query<{ id: string }>(
          `insert into public.prospect_requests
            (session_id, kind, channel, contact_value, consent_version, requester_token_hash, status, created_at, consent_at)
           values ($1, 'call', 'call', '+447700900123', 'v1', repeat('a',64), $2, $3, $3)
           returning id`,
          [sessionId, status, at],
        )
      ).rows[0]!.id;
    const first = await request('withdrawn', '2026-12-02T09:00:00Z');
    const second = await request('open', '2026-12-02T10:00:00Z');
    // The first request's alert lands one second after the prospect replaced it.
    await db.query(
      `insert into public.session_events(session_id, type, occurred_at, meta)
       values ($1, 'request_alert_sent', '2026-12-02T10:00:01Z',
               '{"consent_at":"2026-12-02T09:00:00+00:00"}')`,
      [sessionId],
    );
    await db.exec(
      readFileSync('supabase/migrations/20261209094500_prospect_request_alert_sent.sql', 'utf8'),
    );
    const { rows } = await db.query<{ id: string; alert_sent_at: Date | null }>(
      'select id, alert_sent_at from public.prospect_requests',
    );
    const stamps = new Map(rows.map((row) => [row.id, row.alert_sent_at?.toISOString() ?? null]));
    expect(stamps.get(first)).toBe('2026-12-02T10:00:01.000Z');
    expect(stamps.get(second)).toBeNull();
  } finally {
    await db.close();
  }
});

it('treats an untagged event as not sent when the session has several requests', async () => {
  const db = await createTestDb('20261209094500');
  try {
    const { userId, eventId, codes } = await seedFixture(db, { cards: 1 });
    const sessionId = crypto.randomUUID();
    await db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
      sessionId,
      codes[0],
      eventId,
      userId,
    ]);
    for (const [status, at] of [
      ['withdrawn', new Date(Date.now() - 2 * 3600e3).toISOString()],
      ['open', new Date(Date.now() - 3600e3).toISOString()],
    ] as const) {
      await db.query(
        `insert into public.prospect_requests
          (session_id, kind, channel, contact_value, consent_version, requester_token_hash, status, created_at, consent_at)
         values ($1, 'call', 'call', '+447700900123', 'v1', repeat('a',64), $2, $3, $3)`,
        [sessionId, status, at],
      );
    }
    // An old worker's late alert for the first request, recorded after the second was made.
    await db.query(
      `insert into public.session_events(session_id, type, occurred_at, meta)
       values ($1, 'request_alert_sent', now() - interval '59 minutes', '{"channel":"call"}')`,
      [sessionId],
    );
    await db.exec(
      readFileSync('supabase/migrations/20261209094500_prospect_request_alert_sent.sql', 'utf8'),
    );
    const { rows } = await db.query<{ status: string; alert_sent_at: Date | null }>(
      'select status, alert_sent_at from public.prospect_requests order by status',
    );
    expect(rows.find((r) => r.status === 'open')!.alert_sent_at).toBeNull();
    expect((await db.query('select public.queue_request_alerts() as n')).rows[0]).toEqual({ n: 1 });
  } finally {
    await db.close();
  }
});
