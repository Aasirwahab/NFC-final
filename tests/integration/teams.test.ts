import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasContact } from '@/lib/capture/lead-validation';
import { createTestDb, seedFixture, type Fixture, type TestDb } from './harness';

/** lib/db/team.ts against the real SQL. Made-up people only. */
let db: TestDb;
const { env } = vi.hoisted(() => ({ env: { TEAMS_ENABLED: true, AUTOPILOT_ENABLED: true } }));
vi.mock('@/lib/env', () => ({ env }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      const keys = Object.keys(args);
      try {
        const { rows } = await db.query<{ r: unknown }>(
          `select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`,
          Object.values(args),
        );
        return { data: rows[0]!.r, error: null };
      } catch (error) {
        return {
          data: null,
          error: { message: (error as Error).message, code: (error as { code?: string }).code },
        };
      }
    },
  }),
}));

import {
  cancelInvite,
  createReportLink,
  createTeam,
  getTeam,
  getTeamReport,
  inviteToTeam,
  joinTeam,
  listTeamEvents,
  openSharedReport,
  previewInvite,
  removeFromTeam,
  revokeReportLinks,
  saveStandCost,
  shareEvent,
  switchTeam,
  teamEventState,
} from '@/lib/db/team';

type Person = Fixture & { email: string };
let manager: Person;
let rep: Person;
let teamId: string;

const one = async <T>(sql: string, args: unknown[] = []) =>
  (await db.query<T>(sql, args)).rows[0] as T;

async function person(name: string): Promise<Person> {
  const email = `${name.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const fixture = await seedFixture(db, { cards: 6, email });
  await db.query('update auth.users set email_confirmed_at = now() where id = $1', [
    fixture.userId,
  ]);
  await db.query('update public.profiles set full_name = $2 where id = $1', [fixture.userId, name]);
  await db.query(
    "insert into public.playbook_entries(user_id, problem) values ($1, 'Late deliveries')",
    [fixture.userId],
  );
  return { ...fixture, email };
}

async function join(who: Person, role: 'rep' | 'manager' = 'rep', by = manager) {
  const { token } = await inviteToTeam(by.userId, who.email, role);
  await joinTeam(who.userId, token);
}

/** Registers a card the way a capture does, then saves details. */
async function meet(who: Person, details: Record<string, unknown> = {}, eventId = who.eventId) {
  const id = crypto.randomUUID();
  await db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
    id,
    who.codes.pop(),
    eventId,
    who.userId,
  ]);
  await db.query('select public.save_reviewed_session_details($1, $2, $3::jsonb, false)', [
    id,
    who.userId,
    JSON.stringify({ prospect_name: 'Jules North', problems: ['Late deliveries'], ...details }),
  ]);
  return id;
}

const teamEvent = async () => (await listTeamEvents(manager.userId))[0]!.id;
const met = async () => (await getTeamReport(manager.userId, await teamEvent())).numbers.met;
/** None of these may appear in anything a report returns. */
const CONTACT = {
  prospect_email: 'zeb@hidden.example',
  prospect_phone: '+442079460095',
  linkedin_url: 'https://www.linkedin.com/in/zeb-hidden',
};
const refuses = (work: Promise<unknown>, code: string) =>
  expect(work).rejects.toMatchObject({ code });

beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  env.TEAMS_ENABLED = true;
  manager = await person('Mona');
  rep = await person('Rafi');
  teamId = await createTeam('Example Fleet', manager.email);
  await switchTeam(teamId, true);
});

describe('invites', () => {
  it('works once, for the invited address, and links the team events', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    const { token } = await inviteToTeam(manager.userId, rep.email.toUpperCase(), 'rep');
    expect(await previewInvite(token, rep.email)).toEqual({
      status: 'ok',
      team: 'Example Fleet',
      role: 'rep',
      inviter: 'Mona',
    });
    await joinTeam(rep.userId, token);
    // Same name and date: their own event is used, not a second one.
    expect(await teamEventState(rep.userId, rep.eventId)).toMatchObject({
      teamEventId: await teamEvent(),
    });
    expect(await previewInvite(token, rep.email)).toEqual({ status: 'invalid' });
    await removeFromTeam(manager.userId, rep.userId);
    await refuses(joinTeam(rep.userId, token), 'invite_invalid');
  });

  it('refuses another address, an expired link and a cancelled one', async () => {
    const other = await person('Olga');
    const first = await inviteToTeam(manager.userId, rep.email, 'rep');
    expect(await previewInvite(first.token, other.email)).toEqual({ status: 'wrong_email' });
    await refuses(joinTeam(other.userId, first.token), 'invite_invalid');

    await db.query(
      "update public.team_invites set expires_at = now() - interval '1 second' where id = $1",
      [first.id],
    );
    expect(await previewInvite(first.token, rep.email)).toEqual({ status: 'expired' });
    await refuses(joinTeam(rep.userId, first.token), 'invite_invalid');
    // Someone else holding the link learns nothing about it, not even that it ran out.
    expect(await previewInvite(first.token, other.email)).toEqual({ status: 'wrong_email' });

    const second = await inviteToTeam(manager.userId, rep.email, 'rep');
    await cancelInvite(manager.userId, second.id);
    await refuses(joinTeam(rep.userId, second.token), 'invite_invalid');
  });

  it('expires in seven days, keeps only a hash, and replaces an earlier link', async () => {
    const first = await inviteToTeam(manager.userId, rep.email, 'rep');
    const second = await inviteToTeam(manager.userId, rep.email, 'manager');
    const row = await one<{ days: number; token_hash: string }>(
      `select extract(epoch from expires_at - created_at)::int / 86400 as days, token_hash
         from public.team_invites where id = $1`,
      [second.id],
    );
    expect(row.days).toBe(7);
    expect(row.token_hash).toBe(createHash('sha256').update(second.token).digest('hex'));
    await refuses(joinTeam(rep.userId, first.token), 'invite_invalid');
    await joinTeam(rep.userId, second.token);
    expect((await getTeam(rep.userId))?.role).toBe('manager');
  });

  it('needs a confirmed address, and a rep cannot invite', async () => {
    const { token } = await inviteToTeam(manager.userId, rep.email, 'rep');
    await db.query('update auth.users set email_confirmed_at = null where id = $1', [rep.userId]);
    await refuses(joinTeam(rep.userId, token), 'invite_invalid');
    await db.query('update auth.users set email_confirmed_at = now() where id = $1', [rep.userId]);
    await joinTeam(rep.userId, token);
    await refuses(inviteToTeam(rep.userId, 'x@example.com', 'rep'), 'team_forbidden');
  });

  it('lets a live invite create the account, and only membership use the app', async () => {
    const allowed = (invited: boolean) =>
      one<{ r: boolean }>('select public.team_email_allowed($1, $2) as r', [rep.email, invited]);
    expect((await allowed(true)).r).toBe(false);
    const { token } = await inviteToTeam(manager.userId, rep.email, 'rep');
    expect([(await allowed(true)).r, (await allowed(false)).r]).toEqual([true, false]);
    await joinTeam(rep.userId, token);
    expect((await allowed(false)).r).toBe(true);
    await switchTeam(teamId, false);
    expect((await allowed(false)).r).toBe(false);
    await switchTeam(teamId, true);
    await removeFromTeam(manager.userId, rep.userId);
    expect([(await allowed(true)).r, (await allowed(false)).r]).toEqual([false, false]);
  });

  it('keeps an address only while the invite waits', async () => {
    const invites = () =>
      one<{ emails: string[] | null; n: number }>(
        'select array_agg(email order by email) as emails, count(*)::int as n from public.team_invites where team_id = $1',
        [teamId],
      );
    await join(rep);
    expect(await invites()).toEqual({ emails: [null], n: 1 });

    const gone = await person('Gale');
    await inviteToTeam(manager.userId, gone.email, 'rep');
    // An account that never proved the address cannot take someone's invite away.
    await db.query('update auth.users set email_confirmed_at = null where id = $1', [gone.userId]);
    await db.query('delete from auth.users where id = $1', [gone.userId]);
    expect((await invites()).n).toBe(2);
    await db.query('insert into auth.users(email, email_confirmed_at) values ($1, now())', [
      gone.email,
    ]);
    await db.query('delete from auth.users where email = $1', [gone.email]);
    expect((await invites()).n).toBe(1);

    await inviteToTeam(manager.userId, 'late@example.com', 'rep');
    await inviteToTeam(manager.userId, 'fresh@example.com', 'rep');
    await db.query(
      "update public.team_invites set expires_at = now() - interval '31 days' where email = 'late@example.com'",
    );
    await db.query('select public.team_purge_invites()');
    expect((await invites()).emails).toEqual(['fresh@example.com', null]);
  });
});

describe('which leads count', () => {
  it('counts people met after sharing, and earlier ones only when the rep adds them', async () => {
    await meet(rep);
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep);
    expect(await met()).toBe(0);
    expect((await teamEventState(rep.userId, rep.eventId))?.private).toBe(1);

    await meet(rep);
    expect(await met()).toBe(1);

    await shareEvent(rep.userId, rep.eventId, true);
    expect(await met()).toBe(2);
    expect((await teamEventState(rep.userId, rep.eventId))?.private).toBe(0);
  });

  it('ignores people saved in an event that is not shared, and follows a lead that is refiled', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep);
    const own = await one<{ id: string }>(
      "insert into public.events(user_id, name) values ($1, 'My own dinner') returning id",
      [rep.userId],
    );
    const lead = await meet(rep, {}, own.id);
    expect(await met()).toBe(0);
    const move = (to: string) =>
      db.query('select public.move_session_to_event($1, $2, $3)', [lead, to, rep.userId]);
    await move(rep.eventId);
    expect(await met()).toBe(1);
    await move(own.id);
    expect(await met()).toBe(0);
  });

  it('keeps an old lead private when it is refiled into a shared event', async () => {
    const own = await one<{ id: string }>(
      "insert into public.events(user_id, name) values ($1, 'Before') returning id",
      [rep.userId],
    );
    const lead = await meet(rep, {}, own.id);
    await db.query(
      "update public.sessions set registered_at = now() - interval '2 days' where id = $1",
      [lead],
    );
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep);
    await db.query('select public.move_session_to_event($1, $2, $3)', [
      lead,
      rep.eventId,
      rep.userId,
    ]);
    expect(await met()).toBe(0);
  });

  it('believes a phone about when it met someone only when the server can confirm it', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep);
    await db.query('update public.events set event_date = current_date where id = $1', [
      rep.eventId,
    ]);
    const linked = (ago: string) =>
      db.query(
        'update public.team_event_links set linked_at = now() - $2::interval where user_id = $1',
        [rep.userId, ago],
      );
    // Saved the way the phone's queue saves it: the phone says when, the server says no later than now.
    const offline = async (at: string) => {
      const id = crypto.randomUUID();
      await db.query(`select public.create_rep_lead($1, $2, now() + $3::interval)`, [
        id,
        rep.userId,
        at,
      ]);
      await db.query('select public.save_reviewed_session_details($1, $2, $3::jsonb, false)', [
        id,
        rep.userId,
        JSON.stringify({ prospect_name: 'Offline', problems: [] }),
      ]);
      return id;
    };
    const cases: [string, string, boolean][] = [
      ['1 hour', '2 hours', false], // the phone runs fast: cut back to now, so met at no known time
      ['721 hours', '2 hours', true], // longer than a phone may keep a lead
      ['1 hour', '-30 minutes', false], // waited on the phone, on its word alone
      ['2 days', '-30 minutes', true], // the same, a day clear of the start
      ['1 hour', '-20 seconds', true], // straight through: both clocks agree
      ['10 seconds', '-1 minute', false], // straight through, from before
    ];
    for (const [ago, at, counts] of cases) {
      await linked(ago);
      const id = await offline(at);
      const listed = await one<{ n: number }>(
        'select count(*)::int as n from public.team_leads where session_id = $1',
        [id],
      );
      expect([ago, at, listed.n === 1]).toEqual([ago, at, counts]);
    }
    // Nothing is lost: the rep still sees them, and can add them.
    expect((await teamEventState(rep.userId, rep.eventId))?.private).toBe(3);
    await shareEvent(rep.userId, rep.eventId, true);
    expect(await met()).toBe(6);
  });

  it('counts a photo-only draft exactly because Today and People do', async () => {
    // Their list (lib/db/rep.ts listSessions) and public.team_live_lead must say the same thing.
    expect(readFileSync('lib/db/rep.ts', 'utf8')).toContain(
      "'card_id.not.is.null,details_revision.gt.0,details_completed_at.not.is.null'",
    );
    await shareEvent(manager.userId, manager.eventId, false);
    await db.query(
      `insert into public.sessions(id, user_id, event_id, event_sequence_number, colour_tag, registered_by, details_revision)
       values (gen_random_uuid(), $1, $2, 901, 'red', 'Rep', 1)`,
      [manager.userId, manager.eventId],
    );
    const report = await getTeamReport(manager.userId, await teamEvent());
    expect(report.numbers).toEqual({ met: 1, reach: 0, sent: 0, booked: 0 });
    expect(report.needs.noContact).toBe(0);
  });

  it('does not count an empty lead', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    await db.query(
      `insert into public.sessions(id, user_id, event_id, event_sequence_number, colour_tag, registered_by)
       values (gen_random_uuid(), $1, $2, 900, 'red', 'manual')`,
      [manager.userId, manager.eventId],
    );
    expect(await met()).toBe(0);
  });

  it('drops an erased or deleted lead, and survives the account that shared the event', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep, 'manager');
    const [a, b] = [await meet(rep), await meet(rep)];
    await meet(manager);
    expect(await met()).toBe(3);
    await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [a]);
    expect(await met()).toBe(2);
    await db.query('select public.delete_session($1, $2)', [b, rep.userId]);
    expect(await met()).toBe(1);

    const event = await teamEvent();
    await db.query('delete from public.sessions where user_id = $1', [manager.userId]);
    await db.query('delete from auth.users where id = $1', [manager.userId]);
    expect((await getTeamReport(rep.userId, event)).numbers.met).toBe(0);
  });
});

describe('who may look', () => {
  it('keeps two teams, and a rep and a manager, apart', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep);
    await meet(rep);
    const event = await teamEvent();

    const stranger = await person('Sven');
    await switchTeam(await createTeam('Other Co', stranger.email), true);
    expect(await listTeamEvents(stranger.userId)).toEqual([]);
    expect(await listTeamEvents(rep.userId)).toEqual([]);
    for (const who of [stranger, rep, await person('Nobody')]) {
      await refuses(getTeamReport(who.userId, event), 'team_forbidden');
      await refuses(saveStandCost(who.userId, event, 5, 'GBP'), 'team_forbidden');
      await refuses(createReportLink(who.userId, event, []), 'team_forbidden');
      await refuses(revokeReportLinks(who.userId, event), 'team_forbidden');
    }
    await refuses(shareEvent(rep.userId, manager.eventId, true), 'event_not_found');
    await refuses(removeFromTeam(rep.userId, manager.userId), 'team_forbidden');
    expect(await removeFromTeam(stranger.userId, rep.userId)).toBe(false);
    expect((await getTeam(rep.userId))?.invites).toEqual([]);
  });

  it('gives a manager counts and rep names, and nothing about who was met', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep);
    await meet(rep, {
      prospect_name: 'Zebulon Secret',
      prospect_company: 'Hidden Works',
      ...CONTACT,
      memorable_info: 'private note',
      custom_problems: 'typed detail',
      problems: ['late deliveries', 'Zebulon wants a refund', 'Manual timesheets'],
    });
    const text = JSON.stringify(await getTeamReport(manager.userId, await teamEvent()));
    expect(text).not.toMatch(/zebulon|hidden|private note|typed detail|refund/i);
    const raw = await one<{ r: unknown }>('select public.team_report($1, $2) as r', [
      manager.userId,
      await teamEvent(),
    ]);
    expect(JSON.stringify(raw.r)).not.toMatch(
      /zeb|hidden|private note|typed|refund|@|\+44|7946|linkedin/i,
    );
    expect(await getTeamReport(manager.userId, await teamEvent())).toMatchObject({
      topics: [
        { name: 'Late deliveries', count: 1 },
        { name: 'Manual timesheets', count: 1 },
      ],
      otherTopics: 1,
      members: [{ name: 'Mona' }, { name: 'Rafi', met: 1, reach: 1, booked: 0 }],
    });
  });

  it('stops at once with either switch off', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    const event = await teamEvent();
    const { token } = await createReportLink(manager.userId, event, []);
    await switchTeam(teamId, false);
    expect(await getTeam(manager.userId)).toBeNull();
    expect(await teamEventState(manager.userId, manager.eventId)).toBeNull();
    expect(await openSharedReport(token)).toBeNull();
    await refuses(getTeamReport(manager.userId, event), 'team_forbidden');
    await meet(manager);
    await switchTeam(teamId, true);
    expect(await met()).toBe(0);

    // The app says TEAMS_ENABLED is off: capture stops being counted, and what was counted stays.
    await meet(manager);
    await db.query('select public.team_master(false)');
    await meet(manager);
    await db.query('select public.team_master(true)');
    expect(await met()).toBe(1);

    env.TEAMS_ENABLED = false;
    expect(await getTeam(manager.userId)).toBeNull();
    await refuses(openSharedReport(token), 'team_forbidden');
  });
});

describe('leaving', () => {
  const plan = (session: string, state = 'planned') =>
    db.query(
      `insert into public.autopilot_sends(session_id, user_id, kind, state, reason, due_at, subject, body, to_hash)
       values ($1, $2, 'first', $3, 'needs_approval', now(), 's', 'b', repeat('a', 64))
       on conflict (session_id, kind) do update set state = excluded.state`,
      [session, rep.userId, state],
    );
  const state = (session: string) =>
    one<{ state: string; reason: string }>(
      'select state, reason from public.autopilot_sends where session_id = $1',
      [session],
    );

  it('ends access, stops unsent messages for team leads only, and keeps the numbers', async () => {
    const before = await meet(rep);
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep, 'manager');
    const [shared, unplanned] = [await meet(rep), await meet(rep)];
    const event = await teamEvent();
    const link = await createReportLink(rep.userId, event, []);
    const invite = await inviteToTeam(rep.userId, 'friend@example.com', 'manager');
    await plan(before);
    await plan(shared);

    expect(await removeFromTeam(manager.userId, rep.userId)).toBe(true);
    await refuses(getTeamReport(rep.userId, event), 'team_forbidden');
    expect(await getTeam(rep.userId)).toBeNull();
    expect(await openSharedReport(link.token)).toBeNull();
    expect((await previewInvite(invite.token, 'friend@example.com')).status).toBe('invalid');
    expect(await state(shared)).toEqual({ state: 'stopped', reason: 'left_team' });
    expect((await state(before)).state).toBe('planned');

    // Nothing planned later gets through either.
    await plan(shared);
    await plan(unplanned, 'held');
    expect((await state(shared)).state).toBe('stopped');
    expect((await state(unplanned)).state).toBe('stopped');

    // New people are theirs alone; the team keeps what it had.
    await meet(rep);
    const report = await getTeamReport(manager.userId, event);
    expect(report.numbers.met).toBe(2);
    expect(report.members).toMatchObject([{ name: 'Mona' }, { name: 'Rafi', left: true, met: 2 }]);
  });

  it('refuses the final dispatch of a message planned while the rep was being removed', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep);
    const claim = async (dispatch: boolean, session: string, attempt: string) =>
      (
        await one<{ r: string }>(
          `select public.autopilot_claim_send(s.id, s.user_id, s.version, 1, 'x@example.com',
             gen_random_uuid(), 'r@example.com', $2, $3, 'snapshot') as r
             from public.autopilot_sends s where s.session_id = $1`,
          [session, attempt, dispatch],
        )
      ).r;
    const [planned, reserved] = [await meet(rep), await meet(rep)];
    // Still on the team: the original checks answer, not this one.
    await plan(planned);
    expect(await claim(false, planned, crypto.randomUUID())).toBe('changed');
    await db.query('delete from public.autopilot_sends where user_id = $1', [rep.userId]);
    await removeFromTeam(manager.userId, rep.userId);

    // As if both had slipped past the trigger in a transaction that ran beside the removal.
    const attempt = crypto.randomUUID();
    await db.exec('alter table public.autopilot_sends disable trigger autopilot_sends_team_left');
    await plan(planned);
    await plan(reserved);
    await db.query(
      `update public.autopilot_sends set state = 'sending', sending_at = now(), attempt_id = $2
        where session_id = $1`,
      [reserved, attempt],
    );
    await db.exec('alter table public.autopilot_sends enable trigger autopilot_sends_team_left');
    expect(await claim(false, planned, attempt)).toBe('not_planned');
    expect(await claim(true, reserved, attempt)).toBe('not_planned');
    for (const session of [planned, reserved])
      expect(await state(session)).toEqual({ state: 'stopped', reason: 'left_team' });
  });

  it('locks every card, then every lead, in id order, before it writes', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    await join(rep);
    const leads = [await meet(rep), await meet(rep), await meet(rep), await meet(rep)];
    for (const lead of leads) await plan(lead);
    const { rows } = await db.query<{ id: string; card_id: string }>(
      'select id, card_id from public.sessions where id = any($1)',
      [leads],
    );
    const expected = [
      ...rows.map((row) => `card ${row.card_id}`).sort(),
      ...rows.map((row) => `lead ${row.id}`).sort(),
    ];
    await db.exec(`begin;
      create temp table taken(n serial, what text, left_yet boolean) on commit drop;
      create or replace function public.lock_card(p_card_id uuid) returns void language sql as $$
        insert into pg_temp.taken(what, left_yet) select 'card ' || p_card_id,
          exists (select 1 from public.team_members where user_id = '${rep.userId}' and left_at is not null) $$;
      create or replace function public.lock_session(p_session_id uuid) returns void language sql as $$
        insert into pg_temp.taken(what, left_yet) select 'lead ' || p_session_id,
          exists (select 1 from public.team_members where user_id = '${rep.userId}' and left_at is not null) $$;`);
    try {
      const taken = async () => {
        const seen = await one<{ what: string[]; late: boolean }>(
          'select array_agg(what order by n) as what, bool_or(left_yet) as late from pg_temp.taken',
        );
        await db.exec('truncate pg_temp.taken');
        return seen;
      };
      await shareEvent(rep.userId, rep.eventId, true);
      expect((await taken()).what).toEqual(expected);
      await removeFromTeam(manager.userId, rep.userId);
      expect(await taken()).toEqual({ what: expected, late: false });
    } finally {
      await db.exec('rollback');
    }
  });

  it('never leaves a team without a manager', async () => {
    await join(rep);
    await refuses(removeFromTeam(manager.userId, manager.userId), 'last_manager');
    expect(await removeFromTeam(rep.userId, rep.userId)).toBe(true);
    await join(rep, 'manager');
    expect(await removeFromTeam(manager.userId, manager.userId)).toBe(true);
    await refuses(removeFromTeam(rep.userId, rep.userId), 'last_manager');
  });
});

describe('the report', () => {
  it('agrees with hasContact about who can be reached', async () => {
    const phones = ['+44 (0)20 7946 0095', '7946009', '794600', '1'.repeat(15), '1'.repeat(16)];
    phones.push(
      '07946 0x0095',
      '++442079460095',
      '\u00a07946009\u2003',
      '٠٧٩٤٦٠٠٩٥١',
      '12-34.56 7',
    );
    const emails = ['a@b.co', ' a.b+c@x-y.example.com\ufeff', 'a@b', 'a@b.c', 'a b@c.co', 'é@b.co'];
    emails.push('a@b.co?cc=x', 'a@@b.co', 'a@b..co', `${'a'.repeat(250)}@b.co`, 'a@b.co\nx');
    const site = 'https://www.linkedin.com/in/';
    const links = [`${site}zeb`, `${site}zeb/`, `${site}zeb?x=1#y`, `${site}zeb/details`, site];
    links.push('https://uk.linkedin.com/in/zeb', 'HTTPS://LinkedIn.com/IN/Zeb', `${site}..`);
    links.push('http://www.linkedin.com/in/zeb', 'https://linkedin.com:8443/in/zeb', 'zeb');
    links.push('https://linkedin.com:443/in/zeb', 'https://linkedin.com.evil.example/in/zeb');
    links.push('https://evil-linkedin.com/in/zeb', 'https://me@linkedin.com/in/zeb');
    links.push('https://www.linkedin.com/company/zeb', `${site}${'a'.repeat(100)}`);
    links.push(`${site}${'a'.repeat(101)}`, `${site}زيد-الخطيب`, `${site}${'é'.repeat(17)}`);
    links.push(`${site}${'é'.repeat(16)}`, `${site}a b`, ` ${site}zeb `);
    const none = { email: '', phone: '', linkedin: '' };
    const cases = [
      none,
      ...phones.flatMap((phone) => [
        { ...none, phone },
        { ...none, submittedPhone: phone },
      ]),
      ...emails.flatMap((email) => [
        { ...none, email },
        { ...none, submittedEmail: email },
      ]),
      ...links.map((linkedin) => ({ ...none, linkedin })),
    ] as Parameters<typeof hasContact>[0][];
    const seen = new Set<boolean>();
    for (const c of cases) {
      const { r } = await one<{ r: boolean }>(
        'select public.team_reachable($1, $2, $3, $4, $5) as r',
        [c.email, c.phone, c.linkedin, c.submittedEmail ?? null, c.submittedPhone ?? null],
      );
      expect([c, r]).toEqual([c, hasContact(c)]);
      seen.add(r);
    }
    expect(seen.size).toBe(2);
  });

  it('counts reachable, sent and booked with the app rules', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    await meet(manager);
    const reach = await meet(manager, { prospect_phone: '+442079460095' });
    const booked = await meet(manager, { prospect_email: 'sam@example.com' });
    await db.query('update public.sessions set followup_sent_at = now() where id = $1', [reach]);
    await db.query(
      `insert into public.bookings(session_id, provider_event_id, status)
       values ($1, 'b1', 'confirmed'), ($1, 'b2', 'rescheduled'), ($2, 'b3', 'cancelled')`,
      [booked, reach],
    );
    const event = await teamEvent();
    await saveStandCost(manager.userId, event, 1250.5, 'EUR');
    expect(await getTeamReport(manager.userId, event)).toMatchObject({
      numbers: { met: 3, reach: 2, sent: 1, booked: 1 },
      needs: { noContact: 1, waiting: 0, mailboxOff: [] },
      costPerMeeting: '€1,251',
    });
  });

  it('counts drafts waiting for an OK and a disconnected mailbox only while Autopilot is on', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    const session = await meet(manager);
    const event = await teamEvent();
    const needs = async () => (await getTeamReport(manager.userId, event)).needs;
    await db.query(
      'insert into public.autopilot_settings(user_id, enabled, enabled_at) values ($1, true, now())',
      [manager.userId],
    );
    await db.query(
      `insert into public.autopilot_sends(session_id, user_id, kind, state, reason)
       values ($1, $2, 'first', 'held', 'needs_approval')`,
      [session, manager.userId],
    );
    expect(await needs()).toMatchObject({ waiting: 1, mailboxOff: ['Mona'] });
    await db.query(
      "insert into public.mailbox_connections(user_id, provider, address) values ($1, 'fake', 'm@example.com')",
      [manager.userId],
    );
    expect((await needs()).mailboxOff).toEqual([]);
    await db.query('update public.autopilot_settings set enabled = false where user_id = $1', [
      manager.userId,
    ]);
    expect(await needs()).toMatchObject({ waiting: 0, mailboxOff: [] });
  });

  it('shares totals, and only the topics the manager approved, until it is turned off or runs out', async () => {
    await shareEvent(manager.userId, manager.eventId, false);
    const lead = await meet(manager, {
      prospect_name: 'Zebulon Secret',
      ...CONTACT,
      problems: ['Late deliveries', 'Manual timesheets', 'Call Zebulon at home'],
    });
    await db.query(
      `update public.sessions set prospect_submitted_email = 'zeb2@hidden.example',
              prospect_submitted_phone = '+442079460096' where id = $1`,
      [lead],
    );
    await db.query(
      "insert into public.bookings(session_id, provider_event_id, status) values ($1, 'b9', 'confirmed')",
      [lead],
    );
    const event = await teamEvent();
    await saveStandCost(manager.userId, event, 4321, 'GBP');
    const a = await createReportLink(manager.userId, event, []);
    const b = await createReportLink(manager.userId, event, [
      'Late deliveries',
      'Manual timesheets', // the event's list, not a saved topic
      'Call Zebulon at home', // typed for one person
    ]);
    expect(Math.round((Date.parse(String(a.expiresAt)) - Date.now()) / 86_400_000)).toBe(30);
    const results = {
      name: 'Plant Hire Expo',
      numbers: { met: 1, reach: 1, sent: 0, booked: 1 },
      costPerMeeting: '£4,321',
    };
    expect(await openSharedReport(a.token)).toEqual({ ...results, topics: [] });
    expect(await openSharedReport(b.token)).toEqual({
      ...results,
      topics: [{ name: 'Late deliveries', count: 1 }],
    });
    // What the manager was shown is what the reader gets; a topic saved later stays out.
    expect((await getTeamReport(manager.userId, event)).shareableTopics).toEqual([
      { name: 'Late deliveries', count: 1 },
    ]);
    await db.query(
      "insert into public.playbook_entries(user_id, problem) values ($1, 'Manual timesheets')",
      [manager.userId],
    );
    expect((await openSharedReport(a.token))?.topics).toEqual([]);

    const raw = await one<{ r: Record<string, unknown> }>(
      'select public.team_report_open($1) as r',
      [createHash('sha256').update(a.token).digest('hex')],
    );
    expect(Object.keys(raw.r).sort()).toEqual(
      ['booked', 'cost_per_meeting', 'currency', 'met', 'name', 'reach', 'sent', 'topics'].sort(),
    );
    expect(JSON.stringify(raw.r)).not.toMatch(/zeb|hidden|@|\+44|7946|linkedin|mona|fleet/i);

    await db.query(
      `update public.team_report_links set expires_at = now()
        where token_hash = $1`,
      [createHash('sha256').update(a.token).digest('hex')],
    );
    expect(await openSharedReport(a.token)).toBeNull();
    expect(await openSharedReport(b.token)).not.toBeNull();
    await revokeReportLinks(manager.userId, event);
    expect(await openSharedReport(b.token)).toBeNull();
  });
});

it('gives the browser roles no team table and no team function', async () => {
  const { rows } = await db.query(
    `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
            unnest(array['anon', 'authenticated']) r
      where n.nspname = 'public' and (p.proname like 'team\\_%' or p.proname like '%\\_team\\_%')
        and has_function_privilege(r, p.oid, 'execute')`,
  );
  expect(rows).toEqual([]);
});

it('checks a manager again under the lock removal takes, before a link is made', async () => {
  // One connection here, so the race itself cannot run: this pins the order that closes it.
  const { r } = await one<{ r: string }>(
    "select pg_get_functiondef('public.team_report_share(uuid,uuid,text,text[])'::regprocedure) as r",
  );
  const lock = r.indexOf('for no key update');
  const recheck = r.indexOf('perform public.team_manager_of');
  expect(lock).toBeGreaterThan(-1);
  expect(recheck).toBeGreaterThan(lock);
  expect(r.indexOf('insert into')).toBeGreaterThan(recheck);
});

it('rolls back cleanly and leaves the leads alone', async () => {
  const sql = readFileSync('supabase/migrations/20261225090000_teams.sql', 'utf8');
  const rollback = sql
    .slice(sql.indexOf('\n'), sql.indexOf('-- END ROLLBACK'))
    .replace(/^-- /gm, '');
  await shareEvent(manager.userId, manager.eventId, false);
  await meet(manager);
  const count = () => one<{ n: number }>('select count(*)::int as n from public.sessions');
  const before = await count();
  await db.exec('begin');
  try {
    await db.exec(rollback);
    const left = await one<{ n: number }>(
      `select count(*)::int as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
        where s.nspname = 'public' and c.relname like 'team%'`,
    );
    const functions = await one<{ n: number }>(
      `select count(*)::int as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
        where s.nspname = 'public' and (p.proname like 'team\\_%' or p.proname like '%\\_team\\_%')`,
    );
    expect([left.n, functions.n]).toEqual([0, 0]);
    expect(await count()).toEqual(before);
    await meet(manager);
    const send = await one<{ ok: boolean }>(
      `select has_function_privilege('service_role', p.oid, 'execute') as ok from pg_proc p
        where p.proname = 'autopilot_claim_send'`,
    );
    expect(send.ok).toBe(true);
  } finally {
    await db.exec('rollback');
  }
});
