import type { AutopilotStore } from './engine';
import type { Facts, SendRow } from './types';

/**
 * The engine's reads and writes: each is one call to a function in
 * supabase/migrations/20261224100000_autopilot.sql. The way to reach the database is passed in, so
 * the integration tests run this same code over the in-process Postgres.
 */
export type AutopilotDb = {
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>;
  readSend(sendId: string, userId: string): Promise<SendRow | null>;
  mailboxLost(userId: string, connectionId: string): Promise<void>;
};

export function autopilotStore(db: AutopilotDb): AutopilotStore {
  return {
    async facts(sessionId, userId, kind) {
      return (await db.rpc('autopilot_plan_facts', {
        p_session_id: sessionId,
        p_user_id: userId,
        p_kind: kind,
      })) as Facts | null;
    },
    async ensurePage(sessionId, userId) {
      return (await db.rpc('ensure_lead_page', {
        p_session_id: sessionId,
        p_user_id: userId,
      })) as string | null;
    },
    send: db.readSend,
    async savePlan(plan) {
      return (await db.rpc('autopilot_save_plan', {
        p_session_id: plan.sessionId,
        p_user_id: plan.userId,
        p_kind: plan.kind,
        p_expected_version: plan.expectedVersion,
        p_details_revision: plan.detailsRevision,
        p_state: plan.state,
        p_reason: plan.reason,
        p_due_at: plan.dueAt,
        p_subject: plan.subject,
        p_body: plan.body,
        p_to_email: plan.to,
        p_source_key: plan.sourceKey,
        p_keep_text: plan.keepText,
        p_keep_approval: plan.keepApproval,
      })) as number | null;
    },
    async claim(args) {
      return (await db.rpc('autopilot_claim_send', {
        p_send_id: args.sendId,
        p_user_id: args.userId,
        p_version: args.version,
        p_details_revision: args.detailsRevision,
        p_to_email: args.to,
        p_connection_id: args.connectionId,
        p_from_email: args.from,
        p_attempt_id: args.attemptId,
        p_dispatch: args.dispatch ?? false,
        p_send_snapshot: args.snapshot,
      })) as string;
    },
    async finish(sendId, userId, attemptId, outcome, providerId = null) {
      return (await db.rpc('autopilot_finish', {
        p_send_id: sendId,
        p_user_id: userId,
        p_attempt_id: attemptId,
        p_outcome: outcome,
        p_provider_message_id: providerId,
      })) as boolean;
    },
    async signal(sessionId, userId, signal) {
      return (await db.rpc('autopilot_record_signal', {
        p_session_id: sessionId,
        p_user_id: userId,
        p_signal: signal,
      })) as boolean;
    },
    mailboxLost: db.mailboxLost,
  };
}
