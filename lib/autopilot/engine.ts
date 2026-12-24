import { cardServesPage } from '@/lib/domain/render-state';
import { randomUUID } from 'node:crypto';
import { optOutToken } from '@/lib/mailbox/crypto';
import type { MailRoute } from '@/lib/mailbox/dns-checks';
import { emailDomain } from './address';
import type { Mailbox } from '@/lib/mailbox/types';
import { chooseAddress, decide } from './decide';
import { composeDraft, recipientKey, renderMessage, sameRecipient, sourceKey } from './message';
import {
  allowedSendDay,
  LATE_MS,
  nextSlot,
  NUDGE_AFTER_DAYS,
  nudgeDayReached,
  PREVIEW_MS,
} from './schedule';
import type { Facts, SendKind, SendRow } from './types';

/**
 * Plans and sends. All I/O is injected: production wires Supabase (store.ts), the integration tests
 * run this exact code over the real SQL functions.
 *
 * The order that keeps it safe: read everything, decide, open the mailbox, then ask the database to
 * reserve the row, then recheck it under the same locks at dispatch. The provider is called only
 * after dispatch. A reservation can still be cancelled, and each attempt has its own finish token.
 */

export type SavePlan = {
  sessionId: string;
  userId: string;
  kind: SendKind;
  expectedVersion: number | null;
  detailsRevision: number;
  state: 'planned' | 'held' | 'stopped';
  reason: string | null;
  dueAt: string | null;
  subject: string;
  body: string;
  to: string | null;
  sourceKey: string | null;
  keepText: boolean;
  keepApproval: boolean;
};

export type FinishOutcome = 'sent' | 'not_sent' | 'refused' | 'unsure' | 'mailbox';

export type AutopilotStore = {
  facts(sessionId: string, userId: string, kind: SendKind): Promise<Facts | null>;
  ensurePage(sessionId: string, userId: string): Promise<string | null>;
  /** The row, only when it is this rep's. */
  send(sendId: string, userId: string): Promise<SendRow | null>;
  /** The new version, or null when something changed since the facts were read. */
  savePlan(plan: SavePlan): Promise<number | null>;
  claim(args: {
    sendId: string;
    userId: string;
    version: number;
    detailsRevision: number;
    to: string;
    connectionId: string;
    from: string;
    attemptId: string;
    snapshot: string;
    dispatch?: boolean;
  }): Promise<string>;
  finish(
    sendId: string,
    userId: string,
    attemptId: string | null,
    outcome: FinishOutcome,
    providerId?: string | null,
  ): Promise<boolean>;
  signal(sessionId: string, userId: string, signal: 'replied' | 'bounced'): Promise<boolean>;
  mailboxLost(userId: string, connectionId: string): Promise<void>;
};

export type EngineDeps = {
  store: AutopilotStore;
  /** The rep's mailbox ready to send. Null only when it is signed out for good; a passing fault throws. */
  openMailbox(userId: string): Promise<(Mailbox & { connectionId: string }) | null>;
  checkDomain?(domain: string): Promise<MailRoute>;
  secret: string;
  appUrl: string;
  now(): number;
  log(event: string, details: Record<string, unknown>): void;
};

/** A row still 'sending' after this was left by a crash. Longer than any send call can take. */
export const SENDING_STALE_MS = 10 * 60_000;
/** Someone met longer ago than this is not greeted with "good to meet you". */
const FRESH_MS = 14 * 86_400_000;

export const usablePage = (card: Facts['card']) =>
  Boolean(card?.lead_page && card.status !== 'voided' && cardServesPage(card));

export type PlanResult =
  | { kind: 'saved'; state: 'planned' | 'held' | 'stopped' }
  | { kind: 'unchanged' }
  /** Nothing to do for this lead: not switched on, met earlier, already sent or stopped. */
  | { kind: 'none' }
  /** The page is still being written. */
  | { kind: 'wait' }
  | { kind: 'dns_retry' };

export async function planSend(
  deps: EngineDeps,
  input: {
    sessionId: string;
    userId: string;
    kind: SendKind;
    waitForPage?: boolean;
    allowUnknownDns?: boolean;
    replanVersion?: number;
    signal?: AbortSignal;
  },
): Promise<PlanResult> {
  const { store } = deps;
  const { sessionId, userId, kind } = input;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (input.signal?.aborted) return { kind: 'wait' };
    const facts = await store.facts(sessionId, userId, kind);
    if (input.signal?.aborted) return { kind: 'wait' };
    if (!facts?.settings) return { kind: 'none' };
    const { session, settings, send: row } = facts;
    const now = deps.now();
    if (session.status !== 'active' || session.erasure_requested_at) return { kind: 'none' };
    if (row && row.state !== 'planned' && row.state !== 'held') return { kind: 'none' };

    if (!row) {
      if (!settings.enabled) return { kind: 'none' };
      if (kind === 'nudge') {
        if (facts.first?.state !== 'sent') return { kind: 'none' };
      } else {
        const met = Date.parse(session.registered_at);
        if (
          session.details_revision < 1 ||
          !(met >= Date.parse(settings.enabled_at ?? '')) ||
          now - met > FRESH_MS
        )
          return { kind: 'none' };
      }
    }
    if (
      input.waitForPage &&
      !session.rep_pitch?.trim() &&
      ['queued', 'processing'].includes(session.enrichment_status)
    )
      return { kind: 'wait' };

    const address = chooseAddress(session);
    const firstRecipientMatches =
      address &&
      sameRecipient(
        facts.first?.source_key ?? null,
        recipientKey(session.prospect_name, address.email),
      );
    const connected = facts.mailbox?.status === 'connected' ? facts.mailbox : null;
    const checkMailbox =
      kind === 'nudge' && !address?.callback && firstRecipientMatches && connected;
    const mailbox = checkMailbox ? await deps.openMailbox(userId) : null;
    if (checkMailbox && !mailbox) {
      await store.mailboxLost(userId, checkMailbox.id);
      continue;
    }
    const seesReplies = Boolean(
      mailbox?.capabilities.seesReplies &&
      mailbox.outcome &&
      mailbox.connectionId === facts.mailbox?.id &&
      mailbox.address === facts.mailbox.address,
    );
    const open =
      !session.followup_outcome && !facts.do_not_contact && !facts.booked && !facts.asked;
    if (seesReplies && open && (await heardBack(deps, mailbox!, facts, address?.email))) continue;

    const draft = composeDraft(kind, facts);
    const key = address ? sourceKey(facts, address.email, draft) : null;
    const keepText = Boolean(row?.edited_at && key && sameRecipient(row.source_key, key));
    const sameText =
      (keepText && !row?.batch_review_required) ||
      Boolean(row?.body && key && row.source_key === key);
    const approved = Boolean(row?.approved_at && sameText);
    // The same rule as the save below: doubts settled for another name or address do not count.
    const known = row && key && sameRecipient(row.source_key, key) ? row.cleared : [];
    let decision = decide(
      kind,
      { ...facts, send: row && { ...row, cleared: known } },
      { now, approved, seesReplies },
    );

    if (
      address &&
      (decision.action === 'send' ||
        (decision.action === 'hold' &&
          !['rep_hold', 'paused', 'no_topic', 'check_email'].includes(decision.reason)))
    ) {
      if (deps.checkDomain) {
        if (input.signal?.aborted) return { kind: 'wait' };
        const result = await deps.checkDomain(emailDomain(address.email)!);
        if (input.signal?.aborted) return { kind: 'wait' };
        if (result === 'no_mail') decision = { action: 'hold', reason: 'check_email' };
        if (result === 'unknown' && !input.allowUnknownDns) return { kind: 'dns_retry' };
      } else if (row?.reason === 'check_email' && row.to_email === address.email) {
        return { kind: 'unchanged' };
      } else if (decision.action === 'send') {
        // The durable plan job makes the DNS check before setting a send time.
        return { kind: 'wait' };
      }
    }

    if (input.signal?.aborted) return { kind: 'wait' };

    // Creating the link changes the facts. Reload them before storing the subject,
    // text and source key, including drafts held for rep approval.
    if (
      !usablePage(facts.card) &&
      decision.action !== 'stop' &&
      (decision.action === 'send' ||
        !['no_topic', 'paused', 'check_email'].includes(decision.reason))
    ) {
      if (await store.ensurePage(sessionId, userId)) continue;
      if (decision.action === 'send' || row?.state === 'planned')
        decision = { action: 'hold', reason: 'page_unavailable' };
    }

    // Closed before anything was planned: there is nothing to stop and nothing to show.
    if (decision.action === 'stop' && !row) return { kind: 'none' };
    const state =
      decision.action === 'send' ? 'planned' : decision.action === 'hold' ? 'held' : 'stopped';
    const reason = decision.action === 'send' ? null : decision.reason;
    const currentDue = Date.parse(row?.due_at ?? '');
    const sendNow = row?.kind === 'first' && row.send_now_version === row.version;
    const keepDue =
      row?.state === 'planned' &&
      sameText &&
      (sendNow
        ? row.version !== input.replanVersion &&
          row.source_key === key &&
          now - currentDue <= LATE_MS
        : currentDue > now && allowedSendDay(currentDue, facts.rep?.timezone));
    if (
      row &&
      row.state === state &&
      row.reason === reason &&
      sameText &&
      (state !== 'planned' || keepDue)
    )
      return { kind: 'unchanged' };

    // The rep has just read it: it goes at the next send time. Otherwise they get two hours to look.
    const lead = approved || row?.no_reply_confirmed_at ? 0 : PREVIEW_MS;
    const due =
      keepDue && !sendNow
        ? currentDue
        : nextSlot(
            now,
            settings.send_minute,
            facts.rep?.timezone,
            lead,
            kind === 'nudge' && facts.first?.sent_at
              ? { at: Date.parse(facts.first.sent_at), days: NUDGE_AFTER_DAYS }
              : undefined,
          );
    const saved = await store.savePlan({
      sessionId,
      userId,
      kind,
      expectedVersion: row?.version ?? null,
      detailsRevision: session.details_revision,
      state,
      reason,
      dueAt: state === 'planned' ? new Date(due).toISOString() : null,
      ...draft,
      to: address && address.email.length <= 254 ? address.email : null,
      sourceKey: key,
      keepText,
      keepApproval: approved,
    });
    if (saved !== null) return { kind: 'saved', state };
  }
  // Someone keeps changing this lead. The change that beat us queued its own plan.
  throw new Error('autopilot plan kept changing');
}

/** Records a reply or bounce the mailbox can see. True when there was one. */
async function heardBack(deps: EngineDeps, mailbox: Mailbox, facts: Facts, to?: string) {
  if (!to || !facts.first) return false;
  const outcome = await mailbox.outcome!({ to, idempotencyKey: facts.first.idempotency_key });
  if (outcome === 'none') return false;
  return deps.store.signal(facts.session.id, facts.session.user_id, outcome);
}

export type SendResult =
  | { kind: 'done'; result: string }
  /** Look again in this many seconds. */
  | { kind: 'wait'; seconds: number }
  /** Certainly not sent; the same job may try again. */
  | { kind: 'retry' }
  | { kind: 'dns_retry' };

export async function sendOne(
  deps: EngineDeps,
  input: {
    sendId: string;
    userId: string;
    version: number;
    lastTry: boolean;
    allowUnknownDns?: boolean;
  },
): Promise<SendResult> {
  const { store } = deps;
  const { sendId, userId } = input;
  const row = await store.send(sendId, userId);
  if (!row) return { kind: 'done', result: 'gone' };
  const now = deps.now();

  if (row.state === 'sending') {
    const age = now - Date.parse(row.sending_at!);
    // Another worker may be in the middle of it. Only a stale one is known to have died, and
    // nobody can say whether its message left: never send it again.
    if (age < SENDING_STALE_MS)
      return { kind: 'wait', seconds: Math.ceil((SENDING_STALE_MS - age) / 1000) + 5 };
    await store.finish(sendId, userId, row.attempt_id, 'unsure');
    deps.log('autopilot_send', { sendId, result: 'unsure_after_crash' });
    return { kind: 'done', result: 'unsure' };
  }
  // A newer version has its own job.
  if (row.state !== 'planned' || row.version !== input.version)
    return { kind: 'done', result: 'superseded' };
  const due = Date.parse(row.due_at!);
  if (due > now) return { kind: 'wait', seconds: Math.ceil((due - now) / 1000) };

  const sendNow = row.kind === 'first' && row.send_now_version === row.version;
  const target = { sessionId: row.session_id, userId, kind: row.kind };
  const replan = async (result: string): Promise<SendResult> => {
    const plan = await planSend(deps, {
      ...target,
      allowUnknownDns: input.allowUnknownDns,
      replanVersion: sendNow ? row.version : undefined,
    });
    if (plan.kind === 'dns_retry') return plan;
    deps.log('autopilot_send', { sendId, result });
    return { kind: 'done', result };
  };
  if (now - due > LATE_MS) return replan('late');

  const facts = await store.facts(row.session_id, userId, row.kind);
  if (!facts?.mailbox) return replan('no_mailbox');
  const zone = facts.rep?.timezone;
  if (!sendNow && (!allowedSendDay(now, zone) || !allowedSendDay(due, zone)))
    return replan('send_day');
  if (!usablePage(facts.card)) return replan('page_changed');
  const current = facts.send;
  if (!current || current.version !== row.version) return { kind: 'done', result: 'superseded' };
  const address = chooseAddress(facts.session);
  if (!address) return replan('no_address');
  const draft = composeDraft(row.kind, facts);
  const key = sourceKey(facts, address.email, draft);
  const fresh =
    !sendNow && current.edited_at && !current.batch_review_required
      ? sameRecipient(current.source_key, key)
      : current.source_key === key;
  if (!fresh) return replan('changed');

  const preliminary = decide(row.kind, facts, {
    now,
    approved: Boolean(current.approved_at),
    seesReplies: true, // The adapter is checked below for nudges.
  });
  if (preliminary.action !== 'send') return replan(preliminary.reason);
  if (
    row.kind === 'nudge' &&
    facts.first?.sent_at &&
    !nudgeDayReached(now, Date.parse(facts.first.sent_at), facts.rep?.timezone)
  )
    return replan('early_nudge');

  const mailbox = facts.mailbox.status === 'connected' ? await deps.openMailbox(userId) : null;
  if (!mailbox) {
    await store.mailboxLost(userId, facts.mailbox.id);
    return replan('mailbox');
  }
  if (mailbox.connectionId !== facts.mailbox.id || mailbox.address !== facts.mailbox.address)
    return replan('mailbox_changed');
  const seesReplies = Boolean(mailbox.capabilities.seesReplies && mailbox.outcome);
  if (row.kind === 'nudge' && seesReplies && (await heardBack(deps, mailbox, facts, address.email)))
    return { kind: 'done', result: 'heard_back' };
  const decision = decide(row.kind, facts, {
    now: deps.now(),
    approved: Boolean(current.approved_at),
    seesReplies,
  });
  if (decision.action !== 'send') return replan(decision.reason);

  const message = renderMessage({
    facts,
    draft: { subject: current.subject!, body: current.body! },
    to: address.email,
    appUrl: deps.appUrl,
    optOutToken: optOutToken(deps.secret, userId, current.to_hash!),
    idempotencyKey: current.idempotency_key,
    replyToMessageId: row.kind === 'nudge' ? facts.first?.idempotency_key : null,
  });

  const attemptId = randomUUID();
  const claim = {
    sendId,
    userId,
    version: row.version,
    detailsRevision: facts.session.details_revision,
    to: address.email,
    connectionId: mailbox.connectionId,
    from: mailbox.address,
    attemptId,
    snapshot: facts.send_snapshot,
  };
  const claimed = await store.claim(claim);
  if (claimed === 'not_due' || claimed === 'paced') return { kind: 'wait', seconds: 45 };
  if (claimed === 'daily_limit') return { kind: 'done', result: claimed };
  if (claimed === 'gone' || claimed === 'not_planned') return { kind: 'done', result: claimed };
  if (claimed !== 'claimed') return replan(claimed);

  if (!sendNow && !allowedSendDay(deps.now(), zone)) {
    await store.finish(sendId, userId, attemptId, 'not_sent');
    return replan('send_day');
  }
  const dispatch = await store.claim({ ...claim, dispatch: true });
  if (dispatch !== 'dispatched') {
    await store.finish(sendId, userId, attemptId, 'not_sent');
    if (dispatch === 'paced') return { kind: 'wait', seconds: 45 };
    return replan(dispatch);
  }

  // ---- from here on: one call, and its answer is written down.
  const outcome = await mailbox
    .send(message, current.idempotency_key)
    .catch(() => ({ status: 'unsure' }) as const);
  const finished: FinishOutcome =
    outcome.status === 'signed_out'
      ? 'mailbox'
      : outcome.status === 'not_sent'
        ? outcome.retry && !input.lastTry
          ? 'not_sent'
          : 'refused'
        : outcome.status;
  const providerId = outcome.status === 'sent' ? (outcome.providerId ?? null) : null;
  for (let attempt = 1; ; attempt++) {
    try {
      await store.finish(sendId, userId, attemptId, finished, providerId);
      break;
    } catch (error) {
      // Still unwritten after this, the row stays 'sending' and ends as 'unsure', never sent again.
      if (attempt === 3) throw error;
    }
  }
  deps.log('autopilot_send', { sendId, kind: row.kind, result: finished });
  return finished === 'not_sent' ? { kind: 'retry' } : { kind: 'done', result: finished };
}
