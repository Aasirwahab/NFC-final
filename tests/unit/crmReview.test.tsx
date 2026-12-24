import { describe, expect, it } from 'vitest';
import { peopleLeads } from '@/app/(app)/people/people-board';
import type { CrmLead } from '@/app/(app)/people/crm-table';
import type { BoardSession, EventSummary } from '@/lib/db/rep';

// Synthetic data only: no real people, emails or numbers.
const now = new Date('2026-12-08T18:00:00Z');
const hour = 3_600_000;
const day = 24 * hour;
const at = (ms: number) => new Date(now.getTime() + ms).toISOString();

function session(id: string, over: Partial<BoardSession> = {}): BoardSession {
  return {
    id,
    event_id: 'summit',
    event_sequence_number: 1,
    colour_tag: 'orange',
    prospect_name: `Person ${id}`,
    prospect_company: `Co ${id}`,
    registered_at: at(-day),
    details_completed_at: at(-day),
    enrichment_status: 'completed',
    first_viewed_at: null,
    linkedin_url: null,
    prospect_email: null,
    prospect_submitted_email: null,
    prospect_phone: null,
    prospect_submitted_phone: null,
    cards: { code: 'STRS0001' },
    problems: ['Delivery'],
    custom_problems: null,
    openRequest: null,
    memorable_info: null,
    details_revision: 1,
    pitch_approved_revision: null,
    has_rep_pitch: true,
    bookings: [],
    ...over,
  } as BoardSession;
}

const events = [{ id: 'summit', name: 'Fleet Summit', event_date: '2026-12-08' }] as EventSummary[];
const asked = {
  channel: 'call',
  created_at: at(-hour),
  best_time: null,
} as BoardSession['openRequest'];
const booking = (status: string, starts = at(day)) => ({ status, starts_at: starts });

function rows(sessions: BoardSession[]) {
  return peopleLeads(sessions, events, {
    timezone: 'UTC',
    reviewBeforeLive: false,
    now,
  }) as CrmLead[];
}
const one = (over: Partial<BoardSession> = {}, id = 'x') => rows([session(id, over)])[0]!;

it('shows a readable profile handle in People when the lead has no name or company', () => {
  const lead = one({
    prospect_name: null,
    prospect_company: null,
    linkedin_url: 'https://www.linkedin.com/in/example-badge-413',
  });
  expect(lead.name).toBe('example badge 413');
});

const unknown = (): Partial<BoardSession> => ({
  prospect_name: null,
  prospect_company: null,
  details_completed_at: null,
  enrichment_status: 'pending',
  cards: null,
  problems: [],
  has_rep_pitch: false,
});

const reachable = (): Partial<BoardSession> => ({
  prospect_email: 'synthetic@example.invalid',
  prospect_phone: '+00 000 000 0000',
  linkedin_url: 'https://www.linkedin.com/in/synthetic-person',
});

describe('peopleLeads: pipeline priority', () => {
  it('orders newest first, ties by id, whatever the group', () => {
    const list = rows([
      session('b-old-ask', { registered_at: at(-3 * day), openRequest: asked }),
      session('c-new', { registered_at: at(-hour) }),
      session('a-mid', { registered_at: at(-day) }),
      session('a-tie', { registered_at: at(-day) }),
    ]);
    expect(list.map((l) => l.id)).toEqual(['c-new', 'a-mid', 'a-tie', 'b-old-ask']);
  });

  it('an open ask puts the lead in Reply now', () => {
    const lead = one({ openRequest: asked });
    expect(lead.group).toBe('reply-now');
    expect(lead.status).toBe('Reply now');
    expect(lead.attention).toBe(false);
  });

  it('a booking outranks the ask for the group, but the word stays Reply now with the meeting', () => {
    const lead = one({ openRequest: asked, bookings: [booking('confirmed')] });
    expect(lead.group).toBe('waiting');
    expect(lead.status).toBe('Reply now');
    expect(lead.meeting).toMatch(/9 Dec · 18:00/);
  });

  it('missing conversation notes outrank viewed', () => {
    const lead = one({ first_viewed_at: at(-hour), problems: [], custom_problems: null });
    expect(lead.group).toBe('needs-you');
    expect(lead.status).toBe('Add notes');
    expect(lead.attention).toBe(true);
  });
});

describe('peopleLeads: booked, replied, dropped', () => {
  it('booked: Waiting group, Booked with the time, meeting line, no attention', () => {
    const lead = one({ bookings: [booking('rescheduled')] });
    expect(lead.group).toBe('waiting');
    expect(lead.status).toMatch(/^Booked · .*9 Dec · 18:00$/);
    expect(lead.meeting).toMatch(/9 Dec · 18:00$/);
    expect(lead.attention).toBe(false);
  });

  it('booked without a start time still says Booked', () => {
    expect(one({ bookings: [{ status: 'confirmed' }] }).status).toBe('Booked');
  });

  it('replied (viewed, no ask) is Hot / Viewed', () => {
    const lead = one({ first_viewed_at: at(-hour) });
    expect(lead.group).toBe('hot');
    expect(lead.status).toBe('Viewed');
  });

  it('follow-up sent waits on them even after a view', () => {
    const lead = one({ first_viewed_at: at(-hour), followup_sent_at: at(-2 * hour) });
    expect(lead.group).toBe('waiting');
    expect(lead.status).toBe('Waiting');
  });

  it('dropped: a cancelled booking does not count as booked', () => {
    const lead = one({ first_viewed_at: at(-hour), bookings: [booking('cancelled')] });
    expect(lead.group).toBe('hot');
    expect(lead.status).not.toMatch(/Booked/);
    expect(lead.meeting).toBeNull();
  });

  it('dropped: met in person closes the follow-up as Saved', () => {
    const lead = one({ followup_outcome: 'met_in_person' });
    expect(lead.group).toBe('saved');
    expect(lead.status).toBe('Met in person');
    expect(lead.attention).toBe(false);
  });
});

describe('peopleLeads: unknown leads', () => {
  it('no name, company, card or notes: Needs you, Add notes, counts to fix', () => {
    const lead = one(unknown());
    expect(lead.group).toBe('needs-you');
    expect(lead.status).toBe('Add notes');
    expect(lead.cardFree).toBe(true);
    expect(lead.attention).toBe(true);
    expect(lead.company).toBeNull();
    expect(lead.note).toBeNull();
    expect(lead.customProblems).toBeNull();
    expect(lead.initials).toBe('');
    expect(lead.name.trim()).not.toBe('');
    expect(lead.eventName).toBe('Fleet Summit');
  });

  it('whitespace-only company and note become null', () => {
    const lead = one({ prospect_company: '   ', memorable_info: '  ', custom_problems: ' ' });
    expect(lead.company).toBeNull();
    expect(lead.note).toBeNull();
    expect(lead.customProblems).toBeNull();
  });

  it('an event that is not on the board gives no event name', () => {
    expect(one({ event_id: 'gone' }).eventName).toBeNull();
  });

  it('a bad registered_at does not throw', () => {
    expect(() => one({ registered_at: 'not a date' })).not.toThrow();
  });
});

// Contract for the stage / nextAction / channels fields the parent is integrating.
describe('peopleLeads: stage, next action and contact availability', () => {
  const channelText = (lead: CrmLead) => (lead.channels ?? []).join(' ').toLowerCase();

  it('every row has a non-empty stage', () => {
    const list = rows([
      session('ask', { openRequest: asked }),
      session('booked', { bookings: [booking('confirmed')] }),
      session('dropped', { bookings: [booking('cancelled')] }),
      session('unknown', unknown()),
    ]);
    for (const lead of list) expect(lead.stage?.trim()).toBeTruthy();
  });

  it('booked and unknown leads sit in different stages', () => {
    const booked = one({ bookings: [booking('confirmed')] });
    const blank = one(unknown());
    expect(booked.stage).not.toBe(blank.stage);
  });

  it('a lead waiting on a reply has a next action', () => {
    expect(one({ openRequest: asked }).nextAction?.trim()).toBeTruthy();
  });

  it('channels follow what we can actually reach', () => {
    const all = one(reachable());
    const emailOnly = one({ prospect_email: 'synthetic@example.invalid' });
    const none = one(unknown());
    expect(channelText(all)).toMatch(/email/);
    expect(channelText(all)).toMatch(/linkedin/);
    expect(channelText(all)).toMatch(/call|phone|whatsapp|text|sms/);
    expect(channelText(emailOnly)).toMatch(/email/);
    expect(channelText(emailOnly)).not.toMatch(/linkedin/);
    expect(none.channels ?? []).toEqual([]);
  });

  it('submitted contact details count as reachable', () => {
    const lead = one({ prospect_submitted_email: 'synthetic@example.invalid' });
    expect(channelText(lead)).toMatch(/email/);
  });

  it('never copies raw contact details or private notes into the new fields', () => {
    const lead = one({ ...reachable(), memorable_info: 'SECRET note', openRequest: asked });
    const text = [lead.stage, lead.nextAction, ...(lead.channels ?? [])].join(' ');
    expect(text).not.toContain('synthetic@example.invalid');
    expect(text).not.toContain('000 000');
    expect(text).not.toContain('linkedin.com');
    expect(text).not.toContain('SECRET');
  });
});
