/**
 * Generates lib/db/types.ts from the migrations in supabase/migrations/.
 *
 * The spec's dependency table says "generated Supabase types replace an ORM"
 * (§21). The canonical generator is `supabase gen types typescript`, which needs
 * the Supabase CLI and a running database. This script produces the same shape by
 * applying the repo's migrations to an in-process Postgres and reading
 * information_schema, so the types stay generated — and stay in sync — on any
 * machine, with no Docker and no cloud project.
 *
 *   npm run db:types
 *
 * CI runs it and fails if the result differs from what is committed, which is what
 * stops the types drifting from the schema.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestDb } from '../tests/integration/harness';

/** Postgres type -> TypeScript. Only the types this schema actually uses. */
const TYPE_MAP: Record<string, string> = {
  uuid: 'string',
  text: 'string',
  date: 'string',
  timestamptz: 'string',
  timestamp: 'string',
  int2: 'number',
  int4: 'number',
  int8: 'number',
  numeric: 'number',
  float8: 'number',
  bool: 'boolean',
  json: 'Json',
  jsonb: 'Json',
  _text: 'string[]',
  _timestamptz: 'string[]',
  _uuid: 'string[]',
};

type Column = {
  table_name: string;
  column_name: string;
  udt_name: string;
  is_nullable: 'YES' | 'NO';
  has_default: boolean;
  is_identity: 'YES' | 'NO';
};

/** postgrest-js types every table with its foreign keys, so joins can be typed. */
type Relationship = {
  table_name: string;
  foreign_key_name: string;
  columns: string[];
  referenced_relation: string;
  referenced_columns: string[];
  is_one_to_one: boolean;
};

/**
 * The RPCs from §12 and the Phase 3 job lifecycle. Their signatures are small and part of the
 * spec's API contract, so they are declared here rather than introspected —
 * reading composite return types out of pg_proc would be more machinery than the
 * handful of declarations it replaces.
 */
const FUNCTIONS = `    {
      team_staff_create: { Args: { p_name: string; p_email: string }; Returns: string };
      team_staff_switch: { Args: { p_team: string; p_on: boolean }; Returns: boolean };
      team_email_allowed: { Args: { p_email: string; p_invited: boolean }; Returns: boolean };
      team_mine: { Args: { p_user: string }; Returns: Json };
      team_invite: { Args: { p_actor: string; p_email: string; p_role: string; p_hash: string }; Returns: string };
      team_invite_cancel: { Args: { p_actor: string; p_invite: string }; Returns: boolean };
      team_invite_preview: { Args: { p_hash: string; p_email: string }; Returns: Json };
      team_join: { Args: { p_user: string; p_hash: string }; Returns: string };
      team_remove: { Args: { p_actor: string; p_user: string }; Returns: boolean };
      team_share_event: { Args: { p_user: string; p_event: string; p_earlier: boolean }; Returns: string };
      team_event_state: { Args: { p_user: string; p_event: string }; Returns: Json };
      team_events_for: { Args: { p_actor: string }; Returns: Json };
      team_report: { Args: { p_actor: string; p_team_event: string }; Returns: Json };
      team_stand_cost: { Args: { p_actor: string; p_team_event: string; p_cost: number | null; p_currency: string }; Returns: undefined };
      team_report_share: { Args: { p_actor: string; p_team_event: string; p_hash: string; p_topics: string[] }; Returns: string };
      team_master: { Args: { p_on: boolean }; Returns: undefined };
      team_purge_invites: { Args: Record<never, never>; Returns: number };
      team_report_unshare: { Args: { p_actor: string; p_team_event: string }; Returns: undefined };
      team_report_open: { Args: { p_hash: string }; Returns: Json };
      save_needs_summary: {
        Args: { p_session_id: string; p_user_id: string; p_revision: number; p_version: string | null; p_line: string; p_text: string | null };
        Returns: string;
      };
      crm_consume_state: { Args: { p_user_id: string; p_nonce: string }; Returns: boolean };
      crm_connect: { Args: { p_user_id: string; p_nonce: string; p_account_id: string; p_cipher: string }; Returns: boolean };
      crm_disconnect: { Args: { p_user_id: string; p_generation: string }; Returns: Database['public']['Tables']['crm_connections']['Row'] | null };
      crm_stage: { Args: { p_user_id?: string; p_generation?: string }; Returns: number };
      crm_fence: { Args: { p_job_id: string; p_worker: string; p_generation: string }; Returns: Json };
      crm_progress: { Args: { p_job_id: string; p_worker: string; p_generation: string; p_version: string | null; p_change: Json }; Returns: boolean };
      crm_summary: { Args: { p_user_id: string; p_session_id?: string }; Returns: Json };
      crm_save_details: { Args: { p_user_id: string; p_session_id: string; p_title: string; p_next_step: string }; Returns: boolean };
      crm_retry: { Args: { p_user_id: string; p_session_id: string }; Returns: boolean };
      autopilot_recover_stale: { Args: Record<PropertyKey, never>; Returns: number };
      autopilot_record_signal: {
        Args: { p_session_id: string; p_user_id: string; p_signal: 'replied' | 'bounced'; p_kind?: 'first' | 'nudge'; p_version?: number };
        Returns: boolean;
      };
      autopilot_correct_address: {
        Args: { p_session_id: string; p_user_id: string; p_kind: string; p_version: number; p_old: string; p_new: string };
        Returns: string;
      };
      autopilot_plan_facts: {
        Args: { p_session_id: string; p_user_id: string; p_kind: string };
        Returns: Json;
      };
      autopilot_rep_action: {
        Args: { p_session_id: string; p_user_id: string; p_kind: string; p_action: string; p_version?: number | null; p_subject?: string | null; p_body?: string | null; p_snapshot?: string | null };
        Returns: string;
      };
      autopilot_opt_out: {
        Args: { p_user_id: string; p_address_hash: string; p_address_only?: boolean };
        Returns: boolean;
      };
      setup_link: { Args: {p_user_id:string;p_hash:string;p_seed:Json}; Returns: undefined };
      setup_agent: { Args: {p_hash:string;p_patch:Json}; Returns: Json };
      approve_setup: { Args: {p_user_id:string;p_data:Json}; Returns: undefined };
      save_rep_offers: {
        Args: { p_user_id: string; p_cards: Json; p_default: string | null; p_topics: string[] | null; p_remove?: string };
        Returns: undefined;
      };
      save_captured_details: {
        Args: { p_session_id: string; p_user_id: string; p_details: Json; p_enqueue: boolean; p_expected_revision: number; p_save_id: string; p_join?: string };
        Returns: Json;
      };
      enqueue_email_finder: {
        Args: { p_session_id: string; p_user_id: string; p_revision: number; p_name: string; p_website: string; p_name_key: string; p_domain: string; p_require_profile?: boolean };
        Returns: boolean;
      };
      email_finder_suppressed: {
        Args: { p_user_id: string; p_name_key: string; p_domain: string };
        Returns: boolean;
      };
      reserve_email_finder: {
        Args: { p_session_id: string; p_user_id: string; p_job_id: string; p_attempt: number };
        Returns: string | null;
      };
      finish_email_finder: {
        Args: { p_session_id: string; p_user_id: string; p_job_id: string; p_attempt: number; p_email: string | null; p_checked_at: string | null };
        Returns: boolean;
      };
      review_found_email: {
        Args: { p_session_id: string; p_user_id: string; p_job_id: string; p_use: boolean };
        Returns: boolean;
      };
      create_rep_lead: {
        Args: { p_session_id: string; p_rep_id: string; p_captured_at?: string };
        Returns: string;
      };
      ensure_lead_page: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: string | null;
      };
      lead_followup_offer: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: Json;
      };
      connect_lead_card: {
        Args: { p_session_id: string; p_user_id: string; p_code: string };
        Returns: string;
      };
      issue_screen_card: {
        Args: { p_user_id: string; p_code: string };
        Returns: { code: string; screen_issued_at: string }[];
      };
      ops_card_stock: {
        Args: Record<string, never>;
        Returns: {
          user_id: string;
          in_stock: number;
          handed_out: number;
          lost: number;
          needs_writing: number;
          needs_verifying: number;
          screen_issued: number;
        }[];
      };
      register_card: {
        Args: {
          p_session_id: string;
          p_code: string;
          p_event_id: string;
          p_user_id: string;
          p_registered_by: string;
          p_first_name?: string | null;
        };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      save_card_lead: {
        Args: {
          p_card_id: string;
          p_expected_owner: string;
          p_name: string;
          p_email: string;
          p_phone: string | null;
          p_company: string | null;
          p_note: string | null;
          p_card_unverified: boolean;
          p_consent_version: string;
          p_notify: boolean;
          p_visitor_token_hash?: string | null;
        };
        Returns: boolean;
      };
      save_reviewed_session_details: {
        Args: { p_session_id: string; p_user_id: string; p_details: Json; p_enqueue: boolean; p_expected_revision?: number; p_offline_save_id?: string; p_online_edit?: boolean };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      save_session_details: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_details: Json;
        } & (
          | {
              p_enqueue?: boolean;
              p_expected_revision?: never;
              p_offline_save_id?: never;
              p_online_edit?: never;
            }
          | {
              p_enqueue: boolean;
              p_expected_revision: number;
              p_offline_save_id: string;
              p_online_edit?: boolean;
            }
        );
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      queue_no_tap_followups: {
        Args: { p_now?: string };
        Returns: number;
      };
      queue_request_alerts: {
        Args: { p_now?: string };
        Returns: number;
      };
      save_followup_draft: {
        Args: { p_session_id: string; p_channel: string; p_text: string };
        Returns: boolean;
      };
      count_booked_sessions: {
        Args: { p_session_ids: string[] };
        Returns: number;
      };
      mark_session_booked: {
        Args: { p_session_id: string; p_user_id: string; p_starts_at?: string };
        Returns: string;
      };
      unmark_session_booked: {
        Args: { p_session_id: string; p_user_id: string; p_booking_id: string };
        Returns: boolean;
      };
      mark_followup_sent: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      mark_met_in_person: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      followup_save_version: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_channel: string;
          p_origin: string;
          p_body: string;
          p_subject: string;
          p_gate_status: string;
        };
        Returns: string | null;
      };
      followup_record: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_kind: string;
          p_version_id: string | null;
          p_handoff_id?: string | null;
        };
        Returns: string | null;
      };
      followup_handoff_open: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: string | null;
      };
      followup_record_handoff: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_version_id: string;
          p_ask_id: string | null;
          p_ask_channel: string | null;
          p_ask_contact: string | null;
        };
        Returns: string | null;
      };
      followup_set_reminder: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_version_id: string;
          p_due_at: string;
          p_timezone: string;
        };
        Returns: string | null;
      };
      followup_cancel_reminder: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      finish_card_copy: {
        Args: {p_code: string; p_user_id: string; p_id: string | null; p_email: string; p_sent: boolean};
        Returns: boolean;
      };
      save_page_contact: {
        Args: {
          p_code: string; p_user_id: string; p_session_id: string | null;
          p_answer_token_hash: string; p_visit_token_hash: string | null;
          p_requester_token_hash: string | null; p_screen: boolean;
          p_contact_value: string; p_consent_version: string; p_notify: boolean;
          p_kind: string | null; p_channel: string; p_best_time: string | null; p_separate: Json;
        };
        Returns: {status: string; id?: string | null; consent_at?: string; kind?: string; channel?: string; best_time?: string | null};
      };
      prospect_contact_claim: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_answer_token_hash: string | null;
          p_visit_token_hash: string | null;
          p_request_token_hash: string | null;
          p_screen: boolean;
        };
        Returns: string;
      };
      save_prospect_contact: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_answer_token_hash: string | null;
          p_visit_token_hash: string | null;
          p_request_token_hash: string | null;
          p_screen: boolean;
          p_email: string | null;
          p_phone: string | null;
          p_answers: Json;
          p_consent_version: string;
          p_source: string;
          p_details_revision: number | null;
        };
        Returns: string;
      };
      add_prospect_answers: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_answer_token_hash: string;
          p_screen: boolean;
          p_answers: Json;
          p_channel: string | null;
        };
        Returns: string;
      };
      set_preferred_channel: {
        Args: { p_session_id: string; p_user_id: string; p_channel: string | null };
        Returns: boolean;
      };
      replace_prospect_request: {
        Args: {
          p_session_id: string;
          p_kind: string;
          p_channel: string;
          p_contact_value: string;
          p_best_time: string | null;
          p_consent_version: string;
          p_requester_token_hash: string;
          p_answer_token_hash: string | null;
        };
        Returns: Database['public']['Tables']['prospect_requests']['Row'];
      };
      withdraw_prospect_request: {
        Args: {
          p_session_id: string;
          p_request_id: string;
          p_requester_token_hash: string | null;
          p_answer_token_hash: string | null;
        };
        Returns: Database['public']['Tables']['prospect_requests']['Row'] | null;
      };
      mark_prospect_request_done: {
        Args: { p_session_id: string; p_request_id: string; p_user_id: string };
        Returns: boolean;
      };
      delete_session: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      prospect_remove_session: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_proof: string;
          p_visitor_token_hash?: string;
        };
        Returns: boolean;
      };
      restore_prospect_removal: {
        Args: { p_removal_id: string; p_user_id: string };
        Returns: boolean;
      };
      purge_backlog_exists: {
        Args: { p_months: number; p_now?: string };
        Returns: boolean;
      };
      purge_expired_sessions: {
        Args: { p_months: number; p_now?: string; p_limit?: number };
        Returns: number | null;
      };
      pick_event: {
        Args: { p_user_id: string };
        Returns: string;
      };
      tap_register_card: {
        Args: { p_session_id: string; p_code: string; p_user_id: string; p_registered_by: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      move_session_to_event: {
        Args: { p_session_id: string; p_event_id: string; p_user_id: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      mark_card_lost: {
        Args: { p_code: string; p_user_id: string };
        Returns: undefined;
      };
      record_staff_alert: {
        Args: { p_event: string; p_key: string; p_details: Json };
        Returns: undefined;
      };
      ops_reassign_card: {
        Args: { p_code: string; p_new_user_id: string };
        Returns: undefined;
      };
      release_card: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      queue_event_digests: {
        Args: { p_now?: string };
        Returns: number;
      };
      queue_weekly_digests: {
        Args: { p_now?: string };
        Returns: number;
      };
      confirm_prospect_website: {
        Args: { p_session_id: string; p_user_id: string; p_website: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      void_session: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      record_right_moment: {
        Args: { p_session_id: string; p_type: 'page_returned' | 'booking_opened' };
        Returns: undefined;
      };
      claim_right_moment_alert: {
        Args: { p_job_id: string; p_worker: string };
        Returns: boolean;
      };
      record_prospect_view: {
        Args: { p_session_id: string; p_source?: 'nfc' | 'qr' };
        Returns: boolean;
      };
      claim_jobs: {
        Args: { p_worker: string; p_limit: number; p_types?: string[] | null };
        Returns: Database['public']['Tables']['jobs']['Row'][];
      };
      save_job_step: {
        Args: { p_job_id: string; p_worker: string; p_step: string; p_output: Json };
        Returns: boolean;
      };
      complete_job: {
        Args: { p_job_id: string; p_worker: string };
        Returns: boolean;
      };
      yield_job: {
        Args: { p_job_id: string; p_worker: string; p_delay_seconds?: number };
        Returns: boolean;
      };
      restart_job: {
        Args: { p_job_id: string; p_worker: string };
        Returns: boolean;
      };
      fail_job: {
        Args: {
          p_job_id: string;
          p_worker: string;
          p_error: string;
          p_retry_in_seconds: number | null;
        };
        Returns: string | null;
      };
      reap_jobs: {
        Args: { p_stale_after_seconds: number };
        Returns: { job_id: string; job_type: string; outcome: string }[];
      };
      queue_stats: {
        Args: { p_types?: string[] | null };
        Returns: { claimable: number; running: number; stale_queued: number; unhandled: number }[];
      };
      complete_enrichment: {
        Args: {
          p_session_id: string;
          p_research: Json;
          p_pitch: string;
          p_model: string;
          p_revision?: number | null;
          p_prompt?: string | null;
        };
        Returns: string;
      };
      approve_pitch: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_approved: boolean;
          p_seen_revision?: number | null;
          p_seen_status?: string | null;
        };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      enable_review_before_live: {
        Args: { p_user_id: string };
        Returns: number;
      };
      set_rep_pitch: {
        Args: { p_session_id: string; p_user_id: string; p_text: string | null };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      rate_pitch: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_rating: number;
          p_reason: string | null;
        };
        Returns: Database['public']['Tables']['pitch_ratings']['Row'];
      };
      claim_chat_response: {
        Args: { p_session_id: string; p_cap?: number };
        Returns: number | null;
      };
      release_chat_response: {
        Args: { p_session_id: string };
        Returns: undefined;
      };
      record_chat_turn: {
        Args: { p_session_id: string; p_question: string; p_answer: string };
        Returns: undefined;
      };
      answer_assistant_question: {
        Args: {
          p_id: number;
          p_user_id: string;
          p_public_question: string;
          p_answer: string;
          p_topic?: string;
        };
        Returns: undefined;
      };
      record_assistant_turn: {
        Args: {
          p_session_id: string;
          p_question: string;
          p_answer: string;
          p_source_topics?: string[];
        };
        Returns: undefined;
      };
      record_chat_unanswered: {
        Args: { p_session_id: string; p_question: string };
        Returns: boolean;
      };
      dismiss_chat_question: {
        Args: { p_id: number; p_user_id: string };
        Returns: boolean;
      };
      answer_chat_question: {
        Args: {
          p_id: number;
          p_user_id: string;
          p_public_question: string;
          p_answer: string;
          p_topic?: string;
        };
        Returns: undefined;
      };
      record_booking: {
        Args: {
          p_uid: string;
          p_status: string;
          p_session_id: string | null;
          p_starts_at: string | null;
          p_email: string | null;
          p_name: string | null;
          p_rescheduled_from: string | null;
          p_host_email?: string;
        };
        Returns: string;
      };
      reject_enrichment: {
        Args: {
          p_session_id: string;
          p_research: Json;
          p_reason: string;
          p_revision?: number | null;
        };
        Returns: string;
      };
      enrichment_snapshot: {
        Args: { p_session_id: string };
        Returns: Json;
      };
      requeue_enrichment: {
        Args: { p_session_id: string; p_user_id: string; p_guidance?: string | null };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      enqueue_profile_fetch: {
        Args: { p_session_id: string; p_user_id: string; p_url: string };
        Returns: boolean;
      };
      retry_profile_fetch: {
        Args: { p_session_id: string; p_user_id: string; p_url: string };
        Returns: boolean;
      };
      remove_lead_profile: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      colour_for_sequence: {
        Args: { p_sequence: number };
        Returns: string;
      };
    }`;

function tsType(column: Column): string {
  const base = TYPE_MAP[column.udt_name];
  if (!base) {
    throw new Error(
      `No TypeScript mapping for Postgres type "${column.udt_name}" ` +
        `(${column.table_name}.${column.column_name}). Add it to TYPE_MAP.`,
    );
  }
  return column.is_nullable === 'YES' ? `${base} | null` : base;
}

/** A column may be omitted on insert when the database can supply a value. */
function optionalOnInsert(column: Column): boolean {
  return column.has_default || column.is_identity === 'YES' || column.is_nullable === 'YES';
}

async function main() {
  const db = await createTestDb();

  const { rows } = await db.query<Column>(`
    select c.table_name,
           c.column_name,
           c.udt_name,
           c.is_nullable,
           (c.column_default is not null) as has_default,
           c.is_identity
      from information_schema.columns c
      join information_schema.tables t
        on t.table_schema = c.table_schema and t.table_name = c.table_name
     where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
     order by c.table_name, c.ordinal_position
  `);

  const byTable = new Map<string, Column[]>();
  for (const row of rows) {
    const existing = byTable.get(row.table_name);
    if (existing) existing.push(row);
    else byTable.set(row.table_name, [row]);
  }

  // Foreign keys, so postgrest-js can type an embedded select. isOneToOne is true
  // when the referencing columns are themselves unique — business_profiles.user_id
  // is the case that matters here.
  const relationships = await db.query<Relationship>(`
    with fk as (
      select con.oid,
             con.conname as foreign_key_name,
             src.relname as table_name,
             tgt.relname as referenced_relation,
             con.conrelid,
             con.conkey,
             con.confkey
        from pg_constraint con
        join pg_class src on src.oid = con.conrelid
        join pg_class tgt on tgt.oid = con.confrelid
        join pg_namespace n on n.oid = src.relnamespace
       where con.contype = 'f' and n.nspname = 'public'
    )
    select fk.table_name,
           fk.foreign_key_name,
           fk.referenced_relation,
           (select array_agg(a.attname order by k.ord)
              from unnest(fk.conkey) with ordinality as k(attnum, ord)
              join pg_attribute a on a.attrelid = fk.conrelid and a.attnum = k.attnum)
             as columns,
           (select array_agg(a.attname order by k.ord)
              from unnest(fk.confkey) with ordinality as k(attnum, ord)
              join pg_attribute a on a.attrelid =
                   (select confrelid from pg_constraint where oid = fk.oid)
               and a.attnum = k.attnum)
             as referenced_columns,
           exists (
             select 1 from pg_index i
              where i.indrelid = fk.conrelid
                and i.indisunique
                and i.indpred is null
                and i.indkey::int2[] @> fk.conkey
                and fk.conkey @> i.indkey::int2[]
           ) as is_one_to_one
      from fk
     order by fk.table_name, fk.foreign_key_name
  `);

  const relsByTable = new Map<string, Relationship[]>();
  for (const rel of relationships.rows) {
    const existing = relsByTable.get(rel.table_name);
    if (existing) existing.push(rel);
    else relsByTable.set(rel.table_name, [rel]);
  }

  const tables = [...byTable.entries()]
    .map(([table, columns]) => {
      const row = columns.map((c) => `          ${c.column_name}: ${tsType(c)};`).join('\n');
      const insert = columns
        .map((c) => `          ${c.column_name}${optionalOnInsert(c) ? '?' : ''}: ${tsType(c)};`)
        .join('\n');
      const update = columns.map((c) => `          ${c.column_name}?: ${tsType(c)};`).join('\n');

      const rels = relsByTable.get(table) ?? [];
      const relationships =
        rels.length === 0
          ? '        Relationships: [];'
          : [
              '        Relationships: [',
              ...rels.map(
                (r) =>
                  `          {\n` +
                  `            foreignKeyName: '${r.foreign_key_name}';\n` +
                  `            columns: [${r.columns.map((c) => `'${c}'`).join(', ')}];\n` +
                  `            isOneToOne: ${r.is_one_to_one};\n` +
                  `            referencedRelation: '${r.referenced_relation}';\n` +
                  `            referencedColumns: [${r.referenced_columns
                    .map((c) => `'${c}'`)
                    .join(', ')}];\n` +
                  `          },`,
              ),
              '        ];',
            ].join('\n');

      return [
        `      ${table}: {`,
        `        Row: {`,
        row,
        `        };`,
        `        Insert: {`,
        insert,
        `        };`,
        `        Update: {`,
        update,
        `        };`,
        relationships,
        `      };`,
      ].join('\n');
    })
    .join('\n');

  const output = `/**
 * GENERATED FILE — do not edit by hand.
 *
 * Run \`npm run db:types\` after changing anything in supabase/migrations/.
 * CI fails if this file is out of date with the migrations.
 *
 * Generated from ${byTable.size} tables by scripts/gen-types.ts.
 */

export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];

export type Database = {
  public: {
    Tables: {
${tables}
    };
    Views: Record<never, never>;
    Functions:
${FUNCTIONS};
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
  };
};

/** Shorthands: \`Row<'sessions'>\` reads better than the full path at call sites. */
export type Tables = Database['public']['Tables'];
export type Row<T extends keyof Tables> = Tables[T]['Row'];
export type Insert<T extends keyof Tables> = Tables[T]['Insert'];
export type Update<T extends keyof Tables> = Tables[T]['Update'];
`;

  const target = join(process.cwd(), 'lib', 'db', 'types.ts');
  writeFileSync(target, output, 'utf8');
  console.log(`Wrote ${target} (${byTable.size} tables).`);
  await db.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
