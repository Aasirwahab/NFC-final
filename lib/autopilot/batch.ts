import { createHash } from 'node:crypto';
import { cardServesPage } from '@/lib/domain/render-state';
import { optOutToken } from '@/lib/mailbox/crypto';
import { addressKind, chooseAddress, decide, nameIsDoubtful } from './decide';
import type { EngineDeps } from './engine';
import { composeDraft, renderMessage, sameRecipient, sourceKey } from './message';
import type { Facts } from './types';

export type BatchTarget = {
  sessionId: string;
  version: number;
  key: string;
  exclude?: boolean;
};

export type BatchItem = BatchTarget & {
  kind: 'first';
  name: string;
  email: string;
  headline?: string;
  subject: string;
  text: string;
};

export const BATCH_LIMIT = 500;
export const batchReason = (reason: string | null) =>
  reason === 'unconfirmed_address' || reason === 'needs_approval';

/** Only rows that can go when both checks are answered with this one tap. */
export function batchPreview(
  facts: Facts,
  context: Pick<EngineDeps, 'appUrl' | 'secret' | 'now'>,
): Omit<BatchItem, 'name'> | null {
  const { session, send, card } = facts;
  if (
    !send ||
    send.kind !== 'first' ||
    send.state !== 'held' ||
    !batchReason(send.reason) ||
    !send.subject ||
    !send.body ||
    !send.to_hash ||
    !card?.lead_page ||
    card.status === 'voided' ||
    !cardServesPage(card)
  )
    return null;

  const address = chooseAddress(session);
  if (
    !address ||
    address.email !== send.to_email ||
    nameIsDoubtful(session.prospect_name, address.email) ||
    (!address.callback &&
      addressKind(address.email, {
        name: session.prospect_name,
        company: session.prospect_company,
        website: session.prospect_website,
      }) !== 'work')
  )
    return null;

  const current = sourceKey(facts, address.email, composeDraft('first', facts));
  if (
    send.edited_at && !send.batch_review_required
      ? !sameRecipient(send.source_key, current)
      : send.source_key !== current
  )
    return null;

  const decision = decide(
    'first',
    {
      ...facts,
      send: { ...send, cleared: [...send.cleared, 'unconfirmed_address'] },
    },
    { now: context.now(), approved: true, seesReplies: false },
  );
  if (decision.action !== 'send') return null;

  const message = renderMessage({
    facts,
    to: address.email,
    draft: { subject: send.subject, body: send.body },
    appUrl: context.appUrl,
    optOutToken: optOutToken(context.secret, session.user_id, send.to_hash),
    idempotencyKey: send.idempotency_key,
  });
  const key = createHash('sha256')
    .update(JSON.stringify([session.details_revision, current, message]))
    .digest('hex');
  return {
    sessionId: session.id,
    kind: 'first',
    version: send.version,
    key,
    email: address.email,
    headline: facts.offer?.headline,
    subject: message.subject,
    text: message.text,
  };
}

/** Each row runs in its own transaction. Cancel exclusions before approvals unlock the queue. */
export async function reviewBatch(
  deps: EngineDeps,
  userId: string,
  rows: BatchTarget[],
  apply: (row: BatchTarget, snapshot: string | null) => Promise<unknown>,
) {
  const skipped: string[] = [];
  const approved: BatchTarget[] = [];
  const unique = [...new Map(rows.map((row) => [row.sessionId, row])).values()];
  for (const row of [...unique.filter((r) => r.exclude), ...unique.filter((r) => !r.exclude)]) {
    try {
      const facts = await deps.store.facts(row.sessionId, userId, 'first');
      const preview = facts && batchPreview(facts, deps);
      const snapshot =
        preview?.version === row.version && preview.key === row.key
          ? (facts?.send_snapshot ?? null)
          : null;
      if ((await apply(row, snapshot)) !== 'ok') skipped.push(row.sessionId);
      else if (!row.exclude) approved.push(row);
    } catch {
      skipped.push(row.sessionId);
    }
  }
  return { approved, skipped };
}
