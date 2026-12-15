import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';
import type { Database } from '@/lib/db/types';

// History makes this a one-to-many relationship despite the partial open-row index.
const requestRelationshipIsOneToOne: Database['public']['Tables']['prospect_requests']['Relationships'][0]['isOneToOne'] = false;

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});
const tokenHash = 'a'.repeat(64);

async function contact() {
  const fixture = await seedFixture(db, { cards: 1 });
  const sessionId = crypto.randomUUID();
  await db.query(`select * from public.register_card($1, $2, $3, $4, 'Rep', null)`, [
    sessionId,
    fixture.codes[0],
    fixture.eventId,
    fixture.userId,
  ]);
  await db.query(`update public.sessions set first_viewed_at = now() where id = $1`, [sessionId]);
  return { ...fixture, sessionId };
}
async function request(sessionId: string, requester = tokenHash, answer: string | null = null) {
  return (
    await db.query<{ id: string }>(
      `select * from public.replace_prospect_request($1, 'details', 'whatsapp', '+447700900123', 'today', '2026-11-14-v1', $2, $3)`,
      [sessionId, requester, answer],
    )
  ).rows[0]!;
}

describe('prospect request storage and privacy', () => {
  it('generates a one-to-many relationship for request history', () => {
    expect(requestRelationshipIsOneToOne).toBe(false);
  });
  it('captures the single-contact consent and timestamp and replaces only an open request', async () => {
    const { sessionId, userId } = await contact();
    const first = await request(sessionId);
    const next = await request(sessionId);
    const rows = (
      await db.query<{ id: string; status: string; consent_at: Date; consent_version: string }>(
        'select id, status, consent_at, consent_version from public.prospect_requests where session_id = $1 order by created_at',
        [sessionId],
      )
    ).rows;
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === first.id)?.status).toBe('withdrawn');
    expect(rows.find((row) => row.id === next.id)?.status).toBe('open');
    expect(rows.every((row) => row.consent_version === '2026-11-14-v1' && row.consent_at)).toBe(
      true,
    );
    expect(
      (
        await db.query('select public.mark_prospect_request_done($1, $2, $3) as done', [
          sessionId,
          next.id,
          userId,
        ])
      ).rows,
    ).toEqual([{ done: true }]);
    await request(sessionId);
    expect(
      (
        await db.query('select status, done_at from public.prospect_requests where id = $1', [
          next.id,
        ])
      ).rows[0],
    ).toMatchObject({ status: 'done', done_at: expect.any(Date) });
  });
  it('enforces one open row even for concurrent replacement and rejects direct duplicates', async () => {
    const { sessionId } = await contact();
    await Promise.all([request(sessionId), request(sessionId), request(sessionId)]);
    expect(
      (
        await db.query(
          "select id from public.prospect_requests where session_id = $1 and status = 'open'",
          [sessionId],
        )
      ).rows,
    ).toHaveLength(1);
    await expect(
      db.query(
        `insert into public.prospect_requests(session_id, kind, channel, contact_value, consent_version, requester_token_hash)
      values ($1, 'call', 'call', '+447700900123', '2026-11-14-v1', $2)`,
        [sessionId, tokenHash],
      ),
    ).rejects.toThrow(/duplicate key/);
  });
  it('refuses replacement by another browser unless it holds the original answer token', async () => {
    const { sessionId } = await contact();
    await request(sessionId);
    await expect(request(sessionId, 'b'.repeat(64))).rejects.toThrow(/request_given/);
    await db.query('update public.sessions set prospect_answer_token_hash = $2 where id = $1', [
      sessionId,
      'answer-hash',
    ]);
    await request(sessionId, 'b'.repeat(64), 'answer-hash');
    expect(
      (
        await db.query(
          "select requester_token_hash from public.prospect_requests where session_id = $1 and status = 'open'",
          [sessionId],
        )
      ).rows,
    ).toEqual([{ requester_token_hash: 'b'.repeat(64) }]);
  });
  it('enforces ownership and timestamps Done once, marking follow-up sent', async () => {
    const { sessionId, userId } = await contact();
    const other = await seedFixture(db);
    const saved = await request(sessionId);
    const done = (owner: string) =>
      db.query('select public.mark_prospect_request_done($1, $2, $3) as done', [
        sessionId,
        saved.id,
        owner,
      ]);
    expect((await done(other.userId)).rows).toEqual([{ done: false }]);
    expect((await done(userId)).rows).toEqual([{ done: true }]);
    const first = (
      await db.query('select done_at from public.prospect_requests where id = $1', [saved.id])
    ).rows[0];
    expect((await done(userId)).rows).toEqual([{ done: true }]);
    expect(
      (await db.query('select done_at from public.prospect_requests where id = $1', [saved.id]))
        .rows[0],
    ).toEqual(first);
    expect(
      (await db.query('select followup_sent_at from public.sessions where id = $1', [sessionId]))
        .rows[0],
    ).toEqual({ followup_sent_at: expect.any(Date) });
  });
  it('deletes all request statuses through Remove my details', async () => {
    const { sessionId, userId } = await contact();
    await request(sessionId);
    await request(sessionId);
    await db.query('select public.delete_session($1, $2)', [sessionId, userId]);
    expect(
      (await db.query('select * from public.prospect_requests where session_id = $1', [sessionId]))
        .rows,
    ).toEqual([]);
  });
  it('purges every request with expired contact data', async () => {
    const { sessionId } = await contact();
    await request(sessionId);
    await db.exec('alter table public.sessions disable trigger sessions_set_updated_at');
    try {
      await db.query(
        "update public.sessions set registered_at = '2024-01-01', updated_at = '2024-01-01', first_viewed_at = '2024-01-01' where id = $1",
        [sessionId],
      );
    } finally {
      await db.exec('alter table public.sessions enable trigger sessions_set_updated_at');
    }
    await db.query("select public.purge_expired_sessions(12, '2026-11-14')");
    expect(
      (await db.query('select * from public.prospect_requests where session_id = $1', [sessionId]))
        .rows,
    ).toEqual([]);
  });
  it('allows owner reads only, with no anonymous reads or direct authenticated writes/RPCs', async () => {
    const own = await contact();
    const other = await contact();
    await request(own.sessionId);
    await request(other.sessionId);
    // T-017 revoked every authenticated table grant: the app reads through the service
    // role, so the API role is denied outright.
    await db.exec('begin');
    try {
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [own.userId]);
      await db.exec('set local role authenticated');
      await expect(db.query('select session_id from public.prospect_requests')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await db.exec('rollback');
    }
    // The owner policy is kept as a second layer; prove it still scopes rows if a read
    // grant is ever restored. The grant lives inside the transaction and is rolled back.
    await db.exec('begin');
    try {
      await db.exec('grant select on public.prospect_requests, public.sessions to authenticated');
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [own.userId]);
      await db.exec('set local role authenticated');
      expect((await db.query('select session_id from public.prospect_requests')).rows).toEqual([
        { session_id: own.sessionId },
      ]);
      await expect(
        db.query("update public.prospect_requests set status = 'withdrawn'"),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec('rollback');
    }
    for (const role of ['anon', 'authenticated']) {
      await db.exec('begin');
      try {
        await db.exec(`set local role ${role}`);
        await expect(request(own.sessionId)).rejects.toThrow(/permission denied/);
      } finally {
        await db.exec('rollback');
      }
    }
    await db.exec('begin');
    try {
      await db.exec('set local role anon');
      await expect(db.query('select * from public.prospect_requests')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await db.exec('rollback');
    }
  });
  it('refuses stale holding, inactive, replied, dropped and booked contacts at the write boundary', async () => {
    const { sessionId, userId } = await contact();
    await db.query(
      "update public.sessions set first_viewed_at = now() - interval '25 hours' where id = $1",
      [sessionId],
    );
    await expect(request(sessionId)).rejects.toThrow(/request_not_ready/);
    await db.query('update public.sessions set details_completed_at = now() where id = $1', [
      sessionId,
    ]);
    for (const outcome of ['replied', 'dropped']) {
      await db.query('update public.sessions set followup_outcome = $2 where id = $1', [
        sessionId,
        outcome,
      ]);
      await expect(request(sessionId)).rejects.toThrow(/request_closed/);
    }
    await db.query(
      "update public.sessions set followup_outcome = null, status = 'voided' where id = $1",
      [sessionId],
    );
    await expect(request(sessionId)).rejects.toThrow(/request_not_ready/);
    await db.query("update public.sessions set status = 'active' where id = $1", [sessionId]);
    const existing = await request(sessionId);
    await db.query(
      "insert into public.bookings(session_id, provider, provider_event_id, status) values ($1, 'cal', $2, 'confirmed')",
      [sessionId, crypto.randomUUID()],
    );
    await expect(request(sessionId)).rejects.toThrow(/request_closed/);
    const status = () =>
      db.query('select status from public.prospect_requests where id = $1', [existing.id]);
    expect((await status()).rows).toEqual([{ status: 'open' }]);
    await db.query('select public.mark_prospect_request_done($1, $2, $3)', [
      sessionId,
      existing.id,
      userId,
    ]);
    expect((await status()).rows).toEqual([{ status: 'done' }]);
  });
});

describe('the unalerted-request sweep', () => {
  const sweep = async (at: string) =>
    (
      await db.query<{ n: number }>('select public.queue_request_alerts($1::timestamptz) as n', [
        at,
      ])
    ).rows[0]!.n;
  const jobs = async (sessionId: string) =>
    (
      await db.query(
        `select 1 from public.jobs where session_id = $1 and type = 'notify_contact'`,
        [sessionId],
      )
    ).rows.length;

  it('queues an old open request with no alert, once, and never an alerted or young one', async () => {
    const { sessionId } = await contact();
    const made = await request(sessionId);
    const created = (
      await db.query<{ t: string }>(
        'select created_at::text as t from public.prospect_requests where id = $1',
        [made.id],
      )
    ).rows[0]!.t;
    const plus = (minutes: number) =>
      `select (($1::timestamptz) + make_interval(mins => ${minutes}))::text as t`;
    const at = async (minutes: number) =>
      (await db.query<{ t: string }>(plus(minutes), [created])).rows[0]!.t;

    // Other tests share this database: assert on this session's job, not the count.
    await sweep(await at(1));
    expect(await jobs(sessionId)).toBe(0); // under two minutes: its own enqueue handles it
    await sweep(await at(3));
    expect(await jobs(sessionId)).toBe(1);
    await sweep(await at(4)); // a live job already exists: still one
    expect(await jobs(sessionId)).toBe(1);
    await db.query(`delete from public.jobs where session_id = $1`, [sessionId]);

    await db.query('update public.prospect_requests set alert_sent_at = now() where id = $1', [
      made.id,
    ]);
    await sweep(await at(5));
    expect(await jobs(sessionId)).toBe(0); // alerted: never again
  });

  it('ignores a withdrawn request and one older than three days', async () => {
    const { sessionId } = await contact();
    const made = await request(sessionId);
    const created = (
      await db.query<{ t: string }>(
        'select created_at::text as t from public.prospect_requests where id = $1',
        [made.id],
      )
    ).rows[0]!.t;
    const later = async (interval: string) =>
      (
        await db.query<{ t: string }>(
          `select (($1::timestamptz) + interval '${interval}')::text as t`,
          [created],
        )
      ).rows[0]!.t;
    await sweep(await later('4 days'));
    expect(await jobs(sessionId)).toBe(0);
    await db.query(`update public.prospect_requests set status = 'withdrawn' where id = $1`, [
      made.id,
    ]);
    await sweep(await later('5 minutes'));
    expect(await jobs(sessionId)).toBe(0);
  });
});

describe('the sweep and a rep with no email', () => {
  it('never queues an alert for a rep who has no email address', async () => {
    const { sessionId, userId } = await contact();
    await request(sessionId);
    await db.query('update auth.users set email = null where id = $1', [userId]);
    await db.query("select public.queue_request_alerts(now() + interval '5 minutes')");
    expect(
      (await db.query(`select 1 from public.jobs where session_id = $1`, [sessionId])).rows,
    ).toHaveLength(0);
  });
});

describe('the removal notice', () => {
  it('hides the session and leaves the rep a pending notice with no personal data', async () => {
    const { sessionId, userId, eventId } = await contact();
    expect(
      (
        await db.query('select public.prospect_remove_session($1, $2, $3) as done', [
          sessionId,
          userId,
          'first_visit',
        ])
      ).rows,
    ).toEqual([{ done: true }]);
    // First-visit removal hides now and deletes after the grace period.
    expect(
      (
        await db.query(
          'select 1 from public.sessions where id = $1 and erasure_requested_at is not null',
          [sessionId],
        )
      ).rows,
    ).toHaveLength(1);
    const notices = (
      await db.query<{ user_id: string; event_id: string; proof: string; status: string }>(
        'select user_id, event_id, proof, status from public.prospect_removals where user_id = $1',
        [userId],
      )
    ).rows;
    expect(notices).toEqual([
      { user_id: userId, event_id: eventId, proof: 'first_visit', status: 'pending' },
    ]);
  });

  it('erases at once, leaving an erased notice, when the answers cookie proves it', async () => {
    const { sessionId, userId } = await contact();
    await db.query('select public.prospect_remove_session($1, $2, $3)', [
      sessionId,
      userId,
      'answers',
    ]);
    expect(
      (await db.query('select 1 from public.sessions where id = $1', [sessionId])).rows,
    ).toHaveLength(0);
    expect(
      (await db.query('select status from public.prospect_removals where user_id = $1', [userId]))
        .rows,
    ).toEqual([{ status: 'erased' }]);
  });

  it("writes no notice for a session that is not the caller's", async () => {
    const { sessionId, eventId } = await contact();
    const other = crypto.randomUUID();
    expect(
      (
        await db.query('select public.prospect_remove_session($1, $2, $3) as done', [
          sessionId,
          other,
          'answers',
        ])
      ).rows,
    ).toEqual([{ done: false }]);
    expect(
      (await db.query('select 1 from public.prospect_removals where event_id = $1', [eventId]))
        .rows,
    ).toHaveLength(0);
  });
});

async function withdraw(
  sessionId: string,
  requestId: string,
  requester: string | null = tokenHash,
  answer: string | null = null,
) {
  return (
    await db.query('select id, status from public.withdraw_prospect_request($1, $2, $3, $4)', [
      sessionId,
      requestId,
      requester,
      answer,
    ])
  ).rows[0];
}

it('withdraws once with the requester proof and retries without rewriting the row', async () => {
  const { sessionId } = await contact();
  const other = await contact();
  const { id } = await request(sessionId);
  const otherRequest = await request(other.sessionId);
  expect(await withdraw(sessionId, otherRequest.id)).toEqual({ id: null, status: null });
  expect(await withdraw(sessionId, id, 'b'.repeat(64))).toEqual({ id: null, status: null });
  expect(await withdraw(sessionId, id, null)).toEqual({ id: null, status: null });

  const revision = async () =>
    (
      await db.query('select xmin::text as revision from public.prospect_requests where id = $1', [
        id,
      ])
    ).rows[0];
  const original = await revision();
  await db.exec('set role service_role');
  try {
    expect(await withdraw(sessionId, id)).toEqual({ id, status: 'withdrawn' });
    const withdrawn = await revision();
    expect(withdrawn).not.toEqual(original);
    expect(await withdraw(sessionId, id)).toEqual({ id, status: 'withdrawn' });
    expect(await revision()).toEqual(withdrawn);
  } finally {
    await db.exec('reset role');
  }
  expect(
    (await db.query('select status from public.prospect_requests where id = $1', [otherRequest.id]))
      .rows,
  ).toEqual([{ status: 'open' }]);
});

it('accepts the session answer proof and restricts direct RPC execution to service_role', async () => {
  const { sessionId } = await contact();
  const { id } = await request(sessionId);
  const answer = 'c'.repeat(64);
  await db.query('update public.sessions set prospect_answer_token_hash = $2 where id = $1', [
    sessionId,
    answer,
  ]);
  expect(await withdraw(sessionId, id, null, 'd'.repeat(64))).toEqual({ id: null, status: null });
  expect(await withdraw(sessionId, id, null, answer)).toEqual({ id, status: 'withdrawn' });
  expect(
    (
      await db.query(`select role, has_function_privilege(
        role, 'public.withdraw_prospect_request(uuid,uuid,text,text)', 'execute'
      ) as can_execute from unnest(array['anon', 'authenticated', 'service_role']) as roles(role)`)
    ).rows,
  ).toEqual([
    { role: 'anon', can_execute: false },
    { role: 'authenticated', can_execute: false },
    { role: 'service_role', can_execute: true },
  ]);
});

it('refuses completion, replacement, follow-up and withdrawal after erasure is requested', async () => {
  const { sessionId, userId } = await contact();
  const { id } = await request(sessionId);
  const earlier = await request(sessionId);
  await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [
    sessionId,
  ]);

  await expect(request(sessionId)).rejects.toThrow('request_not_ready');
  expect(
    (
      await db.query('select public.mark_prospect_request_done($1, $2, $3) as done', [
        sessionId,
        earlier.id,
        userId,
      ])
    ).rows,
  ).toEqual([{ done: false }]);
  expect(
    (await db.query('select public.mark_followup_sent($1, $2) as sent', [sessionId, userId])).rows,
  ).toEqual([{ sent: false }]);
  expect(await withdraw(sessionId, earlier.id)).toEqual({ id: null, status: null });
  expect(await withdraw(sessionId, id)).toEqual({ id: null, status: null });
  expect(
    (
      await db.query(
        'select status from public.prospect_requests where session_id = $1 order by status',
        [sessionId],
      )
    ).rows,
  ).toEqual([{ status: 'open' }, { status: 'withdrawn' }]);
});

it('refuses withdrawal after the rep completes the request', async () => {
  const { sessionId, userId } = await contact();
  const { id } = await request(sessionId);
  expect(
    (
      await db.query('select public.mark_prospect_request_done($1, $2, $3) as done', [
        sessionId,
        id,
        userId,
      ])
    ).rows,
  ).toEqual([{ done: true }]);

  expect(await withdraw(sessionId, id)).toEqual({ id: null, status: null });
  expect(
    (await db.query('select status from public.prospect_requests where id = $1', [id])).rows,
  ).toEqual([{ status: 'done' }]);
});

it('refuses withdrawal from a voided session even with the correct requester proof', async () => {
  const { sessionId } = await contact();
  const { id } = await request(sessionId);
  await db.query("update public.sessions set status = 'voided' where id = $1", [sessionId]);

  expect(await withdraw(sessionId, id)).toEqual({ id: null, status: null });
  expect(
    (await db.query('select status from public.prospect_requests where id = $1', [id])).rows,
  ).toEqual([{ status: 'open' }]);
});
