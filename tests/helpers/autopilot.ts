import type { Facts, SendRow } from '@/lib/autopilot/types';

/** Made-up people only. */
export type FactsPatch = {
  [K in keyof Facts]?: Facts[K] extends object | null
    ? Partial<NonNullable<Facts[K]>> | null
    : Facts[K];
};

export const sendRow = (patch: Partial<SendRow> = {}): SendRow => ({
  id: '33333333-3333-4333-8333-333333333333',
  session_id: '11111111-1111-4111-8111-111111111111',
  user_id: '22222222-2222-4222-8222-222222222222',
  kind: 'first',
  state: 'planned',
  reason: null,
  due_at: '2027-01-12T09:00:00Z',
  send_now_version: null,
  subject: 'Good to meet you',
  body: 'Hi Tom',
  to_email: null,
  to_hash: 'a'.repeat(64),
  source_key: null,
  edited_at: null,
  approved_at: null,
  counted_approval: false,
  rep_hold: false,
  cleared: [],
  no_reply_confirmed_at: null,
  version: 1,
  idempotency_key: '44444444-4444-4444-8444-444444444444',
  provider_message_id: null,
  attempt_id: null,
  sending_at: null,
  sent_at: null,
  ...patch,
});

/** A lead with nothing in the way: a work address, a topic, a mailbox, three approvals. */
export function baseFacts(patch: FactsPatch = {}): Facts {
  const base: Facts = {
    send_snapshot: 'fake-snapshot',
    session: {
      id: '11111111-1111-4111-8111-111111111111',
      user_id: '22222222-2222-4222-8222-222222222222',
      status: 'active',
      erasure_requested_at: null,
      registered_at: '2027-01-11T15:00:00Z',
      details_revision: 1,
      details_completed_at: '2027-01-11T15:05:00Z',
      prospect_name: 'Tom Smith',
      prospect_company: 'BuildRite Plant Ltd',
      prospect_email: 'tom.smith@buildrite.co.uk',
      prospect_submitted_email: null,
      prospect_consent_at: null,
      prospect_website: null,
      problems: ['Idle machine tracking'],
      has_typed_conversation: false,
      enrichment_status: 'failed',
      generated_pitch: null,
      rep_pitch: null,
      pitch_approved_revision: null,
      followup_sent_at: null,
      followup_outcome: null,
    },
    booked: false,
    asked: false,
    do_not_contact: null,
    handed_off: false,
    earlier_contact: false,
    card: {
      code: 'ABCD2345',
      status: 'registered',
      written_at: '2027-01-01T00:00:00Z',
      verified_at: '2027-01-01T00:00:00Z',
      screen_issued_at: null,
      prospect_details_removed: false,
    },
    event_name: 'Plant Hire Expo',
    rep: {
      full_name: 'Sam Rivera',
      title: 'Account Manager',
      linkedin_url: 'https://www.linkedin.com/in/sam-rivera-example',
      booking_url: 'https://cal.com/sam-example/15min',
      timezone: 'Europe/London',
      review_before_live: false,
    },
    business_name: 'Example Fleet Ltd',
    settings: {
      enabled: true,
      enabled_at: '2027-01-01T00:00:00Z',
      send_minute: 540,
      approved_count: 3,
      paused_at: null,
    },
    mailbox: {
      id: '55555555-5555-4555-8555-555555555555',
      provider: 'fake',
      address: 'sam@examplefleet.co.uk',
      status: 'connected',
    },
    send: null,
    first: null,
  };
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = base[key as keyof Facts];
    out[key] =
      value && typeof value === 'object' && current && typeof current === 'object'
        ? { ...current, ...value }
        : value;
  }
  return out as Facts;
}
