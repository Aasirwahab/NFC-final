import { describe, expect, it } from 'vitest';
import { addressKind, decide, nameIsDoubtful, NO_REPLY_VALID_MS } from '@/lib/autopilot/decide';
import { recipientKey } from '@/lib/autopilot/message';
import type { Decision, Facts, SendKind } from '@/lib/autopilot/types';
import { baseFacts, sendRow, type FactsPatch } from '../helpers/autopilot';

const NOW = Date.parse('2027-01-12T10:00:00Z');
const answer = (d: Decision) => (d.action === 'send' ? 'send' : `${d.action}:${d.reason}`);
const run = (
  patch: FactsPatch = {},
  kind: SendKind = 'first',
  ctx: Partial<Parameters<typeof decide>[2]> = {},
) =>
  answer(
    decide(
      kind,
      baseFacts({
        send: sendRow({ cleared: ['unconfirmed_address'] }),
        ...patch,
      }),
      { now: NOW, approved: false, seesReplies: false, ...ctx },
    ),
  );

const firstSent = {
  first: sendRow({
    state: 'sent',
    sent_at: '2027-01-09T09:00:00Z',
    source_key: recipientKey('Tom Smith', 'tom.smith@buildrite.co.uk'),
    cleared: ['unconfirmed_address'],
  }),
};
const nudge = { ...firstSent, session: { followup_sent_at: '2027-01-09T09:00:00Z' } };
const confirmed = (ago: number) => ({
  ...nudge,
  send: sendRow({
    kind: 'nudge',
    state: 'held',
    no_reply_confirmed_at: new Date(NOW - ago).toISOString(),
  }),
});

describe('decide: the first message', () => {
  it('sends when everything is known', () => expect(run()).toBe('send'));

  it.each<[string, FactsPatch, string]>([
    ['voided', { session: { status: 'voided' } }, 'stop:removed'],
    ['erasure asked', { session: { erasure_requested_at: 'x' } }, 'stop:removed'],
    ['opted out by address', { do_not_contact: 'opted_out' }, 'stop:opted_out'],
    ['bounced before', { do_not_contact: 'bounced' }, 'stop:bounced'],
    ['dropped', { session: { followup_outcome: 'dropped' } }, 'stop:opted_out'],
    ['replied', { session: { followup_outcome: 'replied' } }, 'stop:replied'],
    ['asked for the rep', { asked: true }, 'stop:replied'],
    ['booked', { booked: true }, 'stop:booked'],
    ['met in person', { session: { followup_outcome: 'met_in_person' } }, 'stop:met_in_person'],
    ['an outcome added later', { session: { followup_outcome: 'new' } }, 'stop:met_in_person'],
    ['sent by hand', { session: { followup_sent_at: 'x' } }, 'stop:sent_by_hand'],
  ])('never goes: %s', (_, patch, expected) => expect(run(patch)).toBe(expected));

  it.each<[string, FactsPatch, string]>([
    ['the rep holds it', { send: sendRow({ rep_hold: true }) }, 'hold:rep_hold'],
    ['switched off', { settings: { enabled: false } }, 'hold:paused'],
    ['paused', { settings: { paused_at: 'x' } }, 'hold:paused'],
    ['no settings', { settings: null }, 'hold:paused'],
    ['no topic', { session: { problems: [] } }, 'hold:no_topic'],
    ['blank topic', { session: { problems: ['  '] } }, 'hold:no_topic'],
    [
      'details never saved',
      { session: { details_completed_at: null, details_revision: 0 } },
      'hold:no_topic',
    ],
    ['no email', { session: { prospect_email: null } }, 'hold:no_email'],
    ['broken email', { session: { prospect_email: 'tom@' } }, 'hold:check_email'],
    [
      'extra fields in the email',
      { session: { prospect_email: 'a@b.co?cc=x@y.co' } },
      'hold:check_email',
    ],
    ['no name', { session: { prospect_name: null } }, 'hold:doubtful_name'],
    [
      "someone else's address",
      { session: { prospect_email: 'sara.jones@buildrite.co.uk' } },
      'hold:doubtful_name',
    ],
    ['free mail', { session: { prospect_email: 'tom.smith@gmail.com' } }, 'hold:personal_address'],
    ['unconfirmed work address', { send: null }, 'hold:unconfirmed_address'],
    ['unknown domain', { session: { prospect_email: 'tom@example.org' } }, 'hold:unknown_address'],
    [
      'unconsented typed address',
      { session: { prospect_email: null, prospect_submitted_email: 'tom@buildrite.co.uk' } },
      'hold:no_email',
    ],
    ['written to before', { earlier_contact: true }, 'hold:earlier_contact'],
    ['opened in their own mail app', { handed_off: true }, 'hold:earlier_contact'],
    ['page waiting for review', { rep: { review_before_live: true } }, 'hold:page_review'],
    ['no mailbox', { mailbox: null }, 'hold:mailbox'],
    ['signed-out mailbox', { mailbox: { status: 'disconnected' } }, 'hold:mailbox'],
    ['fewer than three approved', { settings: { approved_count: 2 } }, 'hold:needs_approval'],
  ])('waits for the rep: %s', (_, patch, expected) => expect(run(patch)).toBe(expected));

  it('goes to a personal address the person gave themselves', () =>
    expect(
      run({
        session: {
          prospect_submitted_email: 'tom.smith@gmail.com',
          prospect_consent_at: '2027-01-11T10:00:00Z',
        },
      }),
    ).toBe('send'));

  it('holds an address from the public form until the rep can corroborate it', () => {
    const submitted = {
      prospect_submitted_email: 'tom.smith@gmail.com',
      prospect_consent_at: '2027-01-11T10:00:00Z',
    };
    expect(run({ session: submitted, send: null })).toBe('hold:unconfirmed_address');
    expect(
      run({ session: { ...submitted, prospect_email: 'tom.smith@gmail.com' }, send: null }),
    ).toBe('send');
  });

  it('honours callback consent without bypassing name review, removal or opt-out', () => {
    const session = {
      callback_requested: true,
      prospect_submitted_email: 'tom.smith@gmail.com',
      prospect_consent_at: '2027-01-11T10:00:00Z',
      prospect_email: null,
    };
    expect(run({ session, send: null })).toBe('send');
    expect(run({ session, send: null, settings: { approved_count: 0 } })).toBe(
      'hold:needs_approval',
    );
    // A forwarded link: somebody else asked, so the rep looks first.
    for (const email of ['chefking@gmail.com', 'customer@example.com', 'alex+tom@example.com']) {
      expect(run({ session: { ...session, prospect_submitted_email: email }, send: null })).toBe(
        'hold:unconfirmed_address',
      );
    }
    for (const email of ['tom+show@example.com', 'tomsmith@example.com', 't.smith@example.com']) {
      expect(run({ session: { ...session, prospect_submitted_email: email }, send: null })).toBe(
        'send',
      );
    }
    expect(run({ session: { ...session, prospect_name: 'Sarah Jones' } })).toBe(
      'hold:doubtful_name',
    );
    expect(run({ session: { ...session, erasure_requested_at: '2027-01-11' } })).toBe(
      'stop:removed',
    );
    expect(run({ session, do_not_contact: 'opted_out' })).toBe('stop:opted_out');
    expect(run({ session, first: sendRow({ state: 'sent' }) }, 'nudge')).toBe(
      'stop:callback_answered',
    );
  });

  it('goes once the rep settled the doubt, but only that one', () => {
    const unknown = { session: { prospect_email: 'tom@example.org' } };
    expect(
      run({ ...unknown, send: sendRow({ cleared: ['unknown_address', 'unconfirmed_address'] }) }),
    ).toBe('send');
    expect(run({ ...unknown, send: sendRow({ cleared: ['doubtful_name'] }) })).toBe(
      'hold:unknown_address',
    );
    // A free mail address cannot be cleared: that needs the person's own consent.
    expect(
      run({
        session: { prospect_email: 'tom.smith@gmail.com' },
        send: sendRow({ cleared: ['personal_address', 'unknown_address'] }),
      }),
    ).toBe('hold:personal_address');
  });

  it('goes when the rep approved this one', () =>
    expect(run({ settings: { approved_count: 0 } }, 'first', { approved: true })).toBe('send'));

  it('approval never overrides a stop or another hold', () => {
    expect(run({ booked: true }, 'first', { approved: true })).toBe('stop:booked');
    expect(run({ mailbox: null }, 'first', { approved: true })).toBe('hold:mailbox');
  });

  it('a page approved for review goes', () =>
    expect(
      run({
        rep: { review_before_live: true },
        session: { enrichment_status: 'completed', pitch_approved_revision: 1 },
      }),
    ).toBe('send'));

  it('a lead with only a typed conversation counts as talked to', () =>
    expect(run({ session: { problems: [], has_typed_conversation: true } })).toBe('send'));
});

describe('decide: the nudge', () => {
  it('asks the rep when the mailbox cannot see replies', () =>
    expect(run(nudge, 'nudge')).toBe('hold:reply_unknown'));
  it('goes when the mailbox can see there was no reply', () =>
    expect(run(nudge, 'nudge', { seesReplies: true })).toBe('send'));
  it("goes on the rep's word, while that word is fresh", () => {
    expect(run(confirmed(3_600_000), 'nudge')).toBe('send');
    expect(run(confirmed(NO_REPLY_VALID_MS), 'nudge')).toBe('hold:reply_unknown');
  });
  it('stops the nudge if the name changes even when the address does not', () => {
    const changed = { ...nudge, session: { ...nudge.session, prospect_name: 'Tom Jones' } };
    expect(run(changed, 'nudge', { seesReplies: true })).toBe('stop:recipient_changed');
  });

  it('never goes without a first message', () => {
    expect(run({}, 'nudge')).toBe('stop:no_first');
    expect(run({ first: sendRow({ state: 'stopped' }) }, 'nudge')).toBe('stop:no_first');
    expect(run({ first: sendRow({ state: 'failed' }) }, 'nudge')).toBe('stop:no_first');
  });
  it.each<[string, FactsPatch, string]>([
    ['replied', { session: { followup_outcome: 'replied' } }, 'stop:replied'],
    ['booked', { booked: true }, 'stop:booked'],
    ['opted out', { do_not_contact: 'opted_out' }, 'stop:opted_out'],
    ['bounced', { do_not_contact: 'bounced' }, 'stop:bounced'],
  ])('stops: %s', (_, patch, expected) => {
    const facts: Facts = baseFacts({ ...confirmed(1000), ...patch });
    expect(answer(decide('nudge', facts, { now: NOW, approved: true, seesReplies: true }))).toBe(
      expected,
    );
  });
});

describe('whose address it is', () => {
  const lead = { name: 'Tom Smith', company: 'BuildRite Plant Ltd', website: null };
  it.each([
    ['tom@buildrite.co.uk', 'work'],
    ['tom@buildriteplant.com', 'work'],
    ['tom@mail.buildriteplant.com', 'work'],
    ['tom@gmail.com', 'personal'],
    ['tom@web.de', 'unknown'],
    ['tom@tomsmithgroundworks.co.uk', 'unknown'],
  ])('%s is %s', (email, kind) => expect(addressKind(email, lead)).toBe(kind));
  it('trusts the website the rep saved', () =>
    expect(addressKind('tom@brp.co.uk', { ...lead, website: 'https://www.brp.co.uk/about' })).toBe(
      'work',
    ));
  it('does not take a sole trader for a company', () =>
    expect(addressKind('tom@smithbuilders.co.uk', { ...lead, company: 'Smith Builders' })).toBe(
      'unknown',
    ));
  it('needs a company to compare with', () =>
    expect(addressKind('tom@acme.com', { ...lead, company: null })).toBe('unknown'));
});

describe('names', () => {
  it.each([
    ['Tom Smith', 'tom.smith@x.co', false],
    ['Tom Smith', 't.smith@x.co', false],
    ['Dr Tom Smith', 'tsmith@x.co', false],
    ['Thomas Smith', 'tom.smith@x.co', false],
    ['José Núñez', 'jose.nunez@x.co', false],
    ['Tom', 'tom@x.co', false],
    ['Tom Smith', 'sara.jones@x.co', true],
    ['Tom Smith', 'info@x.co', true],
    ['', 'tom@x.co', true],
    ['T', 'tom@x.co', true],
    ['Tom 07700', 'tom@x.co', true],
    ['Unknown', 'tom@x.co', true],
  ])('%s at %s: doubtful %s', (name, email, doubtful) =>
    expect(nameIsDoubtful(name, email)).toBe(doubtful),
  );
});

it('uses a default offer for a saved lead without a topic', () => {
  const offer = { headline: 'Make hiring simpler', price: '£90', example: null, steps: [] };
  expect(run({ offer, session: { problems: [] } })).toBe('send');
  expect(
    run({ offer, session: { problems: [], details_completed_at: null, details_revision: 0 } }),
  ).toBe('hold:no_topic');
});
