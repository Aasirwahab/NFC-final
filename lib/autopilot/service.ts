import 'server-only';
import { getProfile } from '@/lib/db/rep';
import { getConnection } from '@/lib/mailbox';
import { checkRecipientDomain } from '@/lib/mailbox/worker';
import { suggestedDomain } from './address';
import { autopilotDeps, autopilotRpc } from './deps';
import { planSend, usablePage } from './engine';
import { chooseAddress } from './decide';
import { composeDraft, sourceKey } from './message';
import type { RepAction } from './copy';
import { nextSlot } from './schedule';
import { APPROVALS_NEEDED, type SendKind } from './types';
import { getAutopilotSettings } from './view';
import { reviewBatch, type BatchTarget } from './batch';
import type { Database } from '@/lib/db/types';

/** What the routes do. The database functions decide; this only calls them for the signed-in rep. */

export type ActionResult =
  | 'ok'
  | 'gone'
  | 'changed'
  | 'sending'
  | 'sent'
  | 'stopped'
  | 'invalid'
  | 'paused'
  | 'mailbox'
  | 'limit';

async function sendNowSnapshot(userId: string, sessionId: string, version?: number) {
  // A lead edit may have queued a new plan without replacing the row yet.
  const facts = await autopilotDeps().store.facts(sessionId, userId, 'first');
  if (!facts?.send || facts.send.version !== version || !usablePage(facts.card)) return null;
  const address = chooseAddress(facts.session);
  if (
    !address ||
    facts.send.source_key !== sourceKey(facts, address.email, composeDraft('first', facts))
  )
    return null;
  return facts.send_snapshot;
}

const REQUEST_PLAN_MS = 4500;
const REQUEST_PLAN_CONCURRENCY = 4;

/** Give the rep an immediate plan where possible. Durable jobs own any DNS retry. */
async function planInRequest(
  userId: string,
  kind: SendKind,
  sessions: string[],
  deps = autopilotDeps(),
) {
  if (!sessions.length) return;
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let next = 0;
  async function work() {
    while (!signal.aborted && next < sessions.length) {
      const sessionId = sessions[next++]!;
      await planSend(
        { ...deps, checkDomain: checkRecipientDomain },
        { sessionId, userId, kind, signal },
      ).catch(() => console.error('autopilot request plan failed'));
    }
  }
  try {
    await Promise.race([
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve();
        }, REQUEST_PLAN_MS);
      }),
      Promise.all(
        Array.from({ length: Math.min(sessions.length, REQUEST_PLAN_CONCURRENCY) }, work),
      ),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function repAction(
  userId: string,
  input: {
    sessionId: string;
    kind: SendKind;
    action: RepAction;
    version?: number;
    subject?: string;
    body?: string;
  },
): Promise<ActionResult> {
  if (input.action === 'bounced') {
    return (await autopilotRpc('autopilot_record_signal', {
      p_session_id: input.sessionId,
      p_user_id: userId,
      p_signal: 'bounced',
      p_kind: input.kind,
      p_version: input.version,
    }))
      ? 'ok'
      : 'changed';
  }
  if (input.action === 'correct_email') {
    const row = (await autopilotDeps().store.facts(input.sessionId, userId, input.kind))?.send;
    const email = row?.to_email;
    const domain = suggestedDomain(email ?? null);
    if (!email || !domain) return 'changed';
    const result = (await autopilotRpc('autopilot_correct_address', {
      p_session_id: input.sessionId,
      p_user_id: userId,
      p_kind: input.kind,
      p_version: input.version,
      p_old: email,
      p_new: email.slice(0, email.lastIndexOf('@') + 1) + domain,
    })) as ActionResult;
    if (result === 'ok') await planInRequest(userId, input.kind, [input.sessionId]);
    return result;
  }
  const result = (await autopilotRpc('autopilot_rep_action', {
    p_session_id: input.sessionId,
    p_user_id: userId,
    p_kind: input.kind,
    p_action: input.action,
    p_version: input.version ?? null,
    p_subject: input.subject ?? null,
    p_body: input.body ?? null,
    p_snapshot:
      input.action === 'send_now' && input.kind === 'first'
        ? await sendNowSnapshot(userId, input.sessionId, input.version)
        : null,
  } satisfies Database['public']['Functions']['autopilot_rep_action']['Args'])) as ActionResult;
  if (result !== 'ok') return result;

  if (['approve', 'clear', 'no_reply', 'release', 'retry'].includes(input.action)) {
    await planInRequest(userId, input.kind, [input.sessionId]);
  }
  if (input.action === 'approve') {
    // The third OK lets the rest go by themselves.
    if (((await getAutopilotSettings(userId))?.approvedCount ?? 0) >= APPROVALS_NEEDED)
      await autopilotRpc('autopilot_replan', { p_user_id: userId, p_reasons: ['needs_approval'] });
  }
  return 'ok';
}

export async function approveBatch(userId: string, rows: BatchTarget[]) {
  const deps = autopilotDeps();
  const { approved, skipped } = await reviewBatch(deps, userId, rows, (row, snapshot) =>
    autopilotRpc('autopilot_batch_review', {
      p_session_id: row.sessionId,
      p_user_id: userId,
      p_version: row.version,
      p_snapshot: snapshot,
      p_exclude: Boolean(row.exclude),
    }),
  );
  // Every approved row has a durable job. Plan now as well so both screens show when it goes.
  await planInRequest(userId, 'first', [...approved.map((row) => row.sessionId), ...skipped], deps);
  if (approved.length) {
    try {
      if (((await getAutopilotSettings(userId))?.approvedCount ?? 0) >= APPROVALS_NEEDED)
        await autopilotRpc('autopilot_replan', {
          p_user_id: userId,
          p_reasons: ['needs_approval'],
        });
    } catch {
      // The send jobs are already queued.
    }
  }
  return { approved: approved.length, skipped };
}

export async function saveSettings(
  userId: string,
  input: { enabled?: boolean; sendMinute?: number; paused?: boolean },
): Promise<'ok' | 'mailbox_needed'> {
  if (input.enabled && (await getConnection(userId))?.status !== 'connected')
    return 'mailbox_needed';
  const before = await getAutopilotSettings(userId);
  await autopilotRpc('autopilot_save_settings', {
    p_user_id: userId,
    p_enabled: input.enabled ?? null,
    p_send_minute: input.sendMinute ?? null,
    p_paused: input.paused ?? null,
  });
  if (input.sendMinute !== undefined && before && before.sendMinute !== input.sendMinute) {
    const profile = await getProfile(userId);
    await autopilotRpc('autopilot_set_due', {
      p_user_id: userId,
      p_due_at: new Date(nextSlot(Date.now(), input.sendMinute, profile?.timezone)).toISOString(),
    });
  }
  return 'ok';
}

/** A mailbox is back: whatever waited for it is decided again. */
export const mailboxConnected = (userId: string) =>
  autopilotRpc('autopilot_replan', { p_user_id: userId, p_reasons: ['mailbox'] });

export async function optOut(userId: string, addressHash: string): Promise<boolean> {
  const scope = { p_user_id: userId, p_address_hash: addressHash };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return (await autopilotRpc('autopilot_opt_out', scope)) === true;
    } catch (error) {
      if (!(error instanceof Error) || error.cause !== '40001') throw error;
    }
  }
  return (await autopilotRpc('autopilot_opt_out', { ...scope, p_address_only: true })) === true;
}
