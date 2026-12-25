/**
 * An event's leads as CSV (spec §26 Phase 7): for the rep's own CRM or a
 * spreadsheet. The private note (`memorable_info`) is never included (§4, §23.1).
 * PURE.
 */

import { answerLine } from './contact-form-view';
import { parseContactFormAnswers } from './contact-form';

export type LeadRow = {
  card_id: string | null;
  event_sequence_number: number;
  colour_tag: string;
  prospect_name: string | null;
  prospect_company: string | null;
  prospect_email: string | null;
  prospect_phone: string | null;
  linkedin_url: string | null;
  prospect_website: string | null;
  problems: string[];
  custom_problems: string | null;
  registered_at: string;
  first_viewed_at: string | null;
  booked: boolean;
  /** What the prospect typed into their own page; kept apart from the rep's entry above. */
  prospect_submitted_email: string | null;
  prospect_submitted_phone: string | null;
  event_name: string | null;
  niche: string | null;
  /** Raw JSON as stored; flattened to "question: answer; ..." on the way out. */
  prospect_form_answers: unknown;
  preferred_channel: string | null;
  followup_sent_at: string | null;
  followup_outcome: string | null;
  /** The latest open or done request from the prospect, if any. */
  request: {
    channel: string;
    kind: string;
    created_at: string;
    best_time: string | null;
    contact_value: string;
  } | null;
};

const HEADER = [
  'card',
  'colour',
  'name',
  'company',
  'email',
  'phone',
  'linkedin',
  'website',
  'problems',
  'registered_at',
  'opened_at',
  'booked',
  'prospect_submitted_email',
  'prospect_submitted_phone',
  'event',
  'category',
  'prospect_answers',
  'preferred_channel',
  'followup_sent_at',
  'followup_outcome',
  'request',
  'request_best_time',
  'request_contact',
];

/**
 * Every field the rep sees on a lead (session columns, plus event name, requests
 * and booked) is decided here: a CSV column below, or a reason it never leaves.
 * A test fails when a lead field is in neither list. Append new columns at the end.
 */
export const LEAD_FIELDS_EXPORTED = [
  'card_id',
  'colour_tag',
  'prospect_name',
  'prospect_company',
  'prospect_email',
  'prospect_phone',
  'linkedin_url',
  'prospect_website',
  'problems',
  'custom_problems',
  'registered_at',
  'first_viewed_at',
  'booked',
  'prospect_submitted_email',
  'prospect_submitted_phone',
  'event_name',
  'niche',
  'prospect_form_answers',
  'preferred_channel',
  'followup_sent_at',
  'followup_outcome',
  'request',
  'best_time',
  'contact_value',
  // The request's own channel, kind and time (session columns of the same name are below).
  'channel',
  'kind',
  'created_at',
  'event_sequence_number',
] as const;

export const LEAD_FIELDS_NEVER_EXPORTED: Record<string, string> = {
  view_count: 'private page activity',
  last_viewed_at: 'private page activity',
  prospect_visit_token_hash: 'internal proof of visit',
  first_view_source: 'only counted per event on the results page (NFC vs QR), not shown per lead',
  chat_response_count: 'only counted per event on the results page, not shown per lead',
  memorable_info: "the rep's private note never leaves the app (spec 4, 23.1)",
  needs_summary: 'private wording for the lead page',
  id: 'internal identifier',
  user_id: 'internal identifier',
  session_id: 'internal identifier',
  status: 'internal state; only active, non-erased leads are exported',
  erasure_requested_at: 'internal removal state; those leads are excluded',
  research: 'generated research text, not lead data',
  generated_pitch: 'generated draft text, not lead data',
  event_id: 'internal identifier; the event column carries its name',
  details_completed_at: 'internal progress marker',
  enrichment_status: 'internal pipeline state',
  registered_by: 'internal provenance marker',
  details_revision: 'internal revision counter',
  capture_email_reviewed: 'internal email provenance marker',
  pitch_approved_revision: 'internal revision counter',
  enrichment_completed_at: 'internal pipeline timestamp',
  rep_pitch_edited_at: 'internal edit timestamp of generated text',
  pitch_approved_at: 'internal review timestamp',
  rep_pitch: 'generated draft text, not lead data',
};

/**
 * RFC 4180 quoting, plus a guard against spreadsheet formula injection: a cell a
 * prospect influenced that starts with = + - @ is prefixed with a quote mark.
 */
export function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  let text = String(value);
  // Also catches a formula hidden behind leading whitespace or a line break.
  if (/^[\t\r]|^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function requestBestTime(request: LeadRow['request']): string | null {
  return request?.best_time ?? null;
}

function requestCell(request: LeadRow['request']): string | null {
  return request ? `${request.channel} ${request.kind} ${request.created_at}` : null;
}

export function leadsCsv(rows: LeadRow[]): string {
  const lines = rows.map((r) =>
    [
      r.card_id ? r.event_sequence_number : null,
      r.card_id ? r.colour_tag : null,
      r.prospect_name,
      r.prospect_company,
      r.prospect_email,
      r.prospect_phone,
      r.linkedin_url,
      r.prospect_website,
      [...r.problems, r.custom_problems].filter(Boolean).join('; ') || null,
      r.registered_at,
      r.first_viewed_at,
      r.booked ? 'yes' : 'no',
      r.prospect_submitted_email,
      r.prospect_submitted_phone,
      r.event_name,
      r.niche,
      parseContactFormAnswers(r.prospect_form_answers).map(answerLine).join('; ') || null,
      r.preferred_channel,
      r.followup_sent_at,
      r.followup_outcome,
      requestCell(r.request),
      requestBestTime(r.request),
      r.request?.contact_value ?? null,
    ]
      .map(csvCell)
      .join(','),
  );
  return [HEADER.join(','), ...lines].join('\r\n');
}
