import type { Offer } from '@/lib/landing/offer';

/** Autopilot's shapes. PURE: safe to import from browser components. */

export type SendKind = 'first' | 'nudge';
export type SendState = 'planned' | 'held' | 'sending' | 'sent' | 'stopped' | 'failed';

/** Why a message waits for the rep. The order is the order they are checked in. */
export const HOLD_REASONS = [
  'rep_hold',
  'paused',
  'no_topic',
  'no_email',
  'check_email',
  'doubtful_name',
  'personal_address',
  'unknown_address',
  'unconfirmed_address',
  'earlier_contact',
  'page_review',
  'page_unavailable',
  'mailbox',
  'reply_unknown',
  'needs_approval',
] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

/** Why a message will never go. */
export type StopReason =
  | 'removed'
  | 'opted_out'
  | 'bounced'
  | 'replied'
  | 'booked'
  | 'met_in_person'
  | 'sent_by_hand'
  | 'callback_answered'
  | 'no_first'
  | 'recipient_changed';

export type Decision =
  | { action: 'send' }
  | { action: 'hold'; reason: HoldReason }
  | { action: 'stop'; reason: StopReason };

/** Doubts a rep may settle with one tap. The rest need the missing thing itself. */
export const CLEARABLE = [
  'doubtful_name',
  'unknown_address',
  'unconfirmed_address',
  'earlier_contact',
] as const;

/** Sends the rep approves by hand before any goes by itself. */
export const APPROVALS_NEEDED = 3;
export const DEFAULT_SEND_MINUTE = 9 * 60;

export type SendRow = {
  id: string;
  session_id: string;
  user_id: string;
  kind: SendKind;
  state: SendState;
  reason: string | null;
  due_at: string | null;
  send_now_version: number | null;
  subject: string | null;
  body: string | null;
  to_email: string | null;
  to_hash: string | null;
  source_key: string | null;
  edited_at: string | null;
  approved_at: string | null;
  counted_approval: boolean;
  batch_review_required?: boolean;
  rep_hold: boolean;
  cleared: string[];
  no_reply_confirmed_at: string | null;
  version: number;
  idempotency_key: string;
  provider_message_id: string | null;
  attempt_id: string | null;
  sending_at: string | null;
  sent_at: string | null;
};

/** What `autopilot_facts` returns (supabase/migrations/20261224100000_autopilot.sql). */
export type Facts = {
  send_snapshot: string;
  session: {
    id: string;
    user_id: string;
    status: string;
    erasure_requested_at: string | null;
    registered_at: string;
    details_revision: number;
    details_completed_at: string | null;
    prospect_name: string | null;
    prospect_company: string | null;
    prospect_email: string | null;
    rep_email_reviewed?: boolean;
    capture_email_shared?: boolean;
    prospect_submitted_email: string | null;
    prospect_consent_at: string | null;
    email_copy_only?: boolean;
    callback_requested?: boolean;
    prospect_website: string | null;
    problems: string[] | null;
    has_typed_conversation: boolean;
    enrichment_status: string;
    generated_pitch: string | null;
    rep_pitch: string | null;
    pitch_approved_revision: number | null;
    followup_sent_at: string | null;
    followup_outcome: string | null;
  };
  booked: boolean;
  asked: boolean;
  do_not_contact: 'opted_out' | 'bounced' | null;
  handed_off: boolean;
  earlier_contact: boolean;
  offer?: Offer | null;
  card: {
    code: string;
    lead_page?: boolean;
    status: string;
    written_at: string | null;
    verified_at: string | null;
    screen_issued_at: string | null;
    prospect_details_removed: boolean;
  } | null;
  event_name: string | null;
  rep: {
    full_name: string | null;
    title: string | null;
    linkedin_url: string | null;
    booking_url: string | null;
    timezone: string | null;
    review_before_live: boolean;
  } | null;
  business_name: string | null;
  settings: {
    enabled: boolean;
    enabled_at: string | null;
    send_minute: number;
    approved_count: number;
    paused_at: string | null;
  } | null;
  mailbox: { id: string; provider: string; address: string; status: string } | null;
  send: SendRow | null;
  first: SendRow | null;
};
