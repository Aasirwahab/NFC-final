import { generateText, NoObjectGeneratedError, Output, type ModelMessage } from 'ai';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { fail, json, readJson } from '@/lib/api';
import { modelFor } from '@/lib/ai/models';
import {
  CHAT_CAP,
  MAX_QUESTION_CHARS,
  capReachedReply,
  chatContext,
  chatInstructions,
  checkReply,
  fallbackReply,
  modelReplySchema,
  parseModelReply,
  type ModelReply,
  smallTalkReply,
} from '@/lib/chat/assistant';
import { pageGate } from '@/lib/db/landing';
import { getRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { REP_DEVICE_COOKIE } from '@/lib/domain/audience';
import { isLandingCode, normaliseCode } from '@/lib/domain/codes';
import { redactContacts, routeKnownIntent } from '@/lib/chat/intent';
import { availableActions } from '@/lib/landing/actions';
import { emailConfigured } from '@/lib/email/mailer';
import { snapshotSchema } from '@/lib/enrich/snapshot';
import { env } from '@/lib/env';
import { spendDailyBudget } from '@/lib/security/budget';
import {
  IP_STRIKE_LIMIT,
  SESSION_STRIKE_LIMIT,
  lockedReply,
  newCanary,
  preFilter,
  sanitiseInput,
} from '@/lib/chat/guard';
import { addStrike, checkRateLimit, clientIp, readStrikes } from '@/lib/security/rate-limit';

/**
 * POST /api/chat — the prospect page's assistant (spec §18).
 *
 *   200 { reply, remaining, outcome?, actionId? }            an answer, or the static cap message
 *   400 invalid_request                 404 not_found (says nothing about the code)

 *   409 not_ready                       the page is held for the rep's review (no model call, no claim)
 *   403 owner_preview                   the rep's own preview never spends a question
 *   429 rate_limited                    502 chat_unavailable (the claim is handed back)
 *   503 chat_unavailable                the rate limiter is down: no model call at all
 *   503 chat_disabled                   the kill switch (§18.2)
 *
 * The model key never reaches the browser. The browser sends only the new
 * question: the history comes from chat_messages, so a client cannot invent
 * earlier assistant turns to steer the next one.
 */

export const dynamic = 'force-dynamic';
// The model call alone may take up to MODEL_TIMEOUT_MS; keep the function alive past it so a
// claimed question is always released.
export const maxDuration = 60;

const HISTORY_TURNS = 8;
const MODEL_TIMEOUT_MS = 20_000;
const SESSION_STRIKE_TTL = 24 * 60 * 60;
const IP_STRIKE_TTL = 60 * 60;

const requestSchema = z.object({
  code: z.string().trim().min(1).max(32),
  message: z.string().trim().min(1).max(MAX_QUESTION_CHARS),
});

export async function POST(request: Request) {
  // §18.2: one env flag turns the chatbot off; the widget shows its static answer.
  if (!env.CHAT_ENABLED) return fail('chat_disabled', 503);

  const parsed = requestSchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  // Invisible characters (tag, bidi, zero-width) are removed before anything reads, stores
  // or sends the message.
  const message = sanitiseInput(parsed.data.message);
  if (!message) return fail('invalid_request', 400);

  const code = normaliseCode(parsed.data.code);
  const ip = clientIp(await headers());
  const miss = async () => {
    await checkRateLimit('landingMiss', ip);
    return fail('not_found', 404);
  };

  if (!isLandingCode(code)) return miss();

  const limit = await checkRateLimit('chat', ip);
  // The limiter itself is down: refuse rather than make unmetered model calls (it alerts).
  if (limit.degraded && !limit.allowed) {
    return fail('chat_unavailable', 503, { retryAfter: limit.retryAfter });
  }
  if (!limit.allowed) return fail('rate_limited', 429);

  const db = serviceClient();

  // Answer only when the page itself would show the full brief: a written-but-unverified
  // sticker, a card without details and a held page all get the page's own "not ready"
  // answer, before any claim on the five-question budget or any model call.
  const gate = await pageGate(code);
  // A failed read is not a miss: tell the widget to retry, and spend nothing.
  if (gate.kind === 'unavailable') return fail('chat_unavailable', 502);
  if (gate.kind === 'held') return fail('not_ready', 409);
  if (gate.kind !== 'ready') return miss();
  const { session } = gate;

  // The rep previewing their own page must not spend the prospect's questions —
  // signed in, or recognised by the rep-device cookie after the session expired.
  const [rep, cookieStore] = await Promise.all([getRep(), cookies()]);
  if (
    rep?.userId === session.user_id ||
    cookieStore.get(REP_DEVICE_COOKIE)?.value === session.user_id
  ) {
    return fail('owner_preview', 403);
  }

  const { data: rawSnapshot, error: snapshotError } = await db.rpc('enrichment_snapshot', {
    p_session_id: session.id,
  });
  const snapshot = snapshotSchema.safeParse(rawSnapshot);
  if (snapshotError || !snapshot.success) {
    console.error(JSON.stringify({ event: 'chat_snapshot_failed', sessionId: session.id }));
    return fail('chat_unavailable', 502);
  }

  const actions = availableActions(snapshot.data, { emailEnabled: emailConfigured() });
  const context = chatContext(snapshot.data, actions);
  const strikeKeys = {
    session: `session:${session.id}`,
    ip: ip === 'unknown' ? null : `ip:${ip}`,
  };
  /** One strike for this session and IP; logs `chat_locked` the moment either closes the chat. */
  const strike = async (reason: string) => {
    const [sessionCount, ipCount] = await Promise.all([
      addStrike(strikeKeys.session, SESSION_STRIKE_TTL),
      strikeKeys.ip ? addStrike(strikeKeys.ip, IP_STRIKE_TTL) : Promise.resolve(0),
    ]);
    const scopes = [
      ...(sessionCount === SESSION_STRIKE_LIMIT ? ['session'] : []),
      ...(ipCount === IP_STRIKE_LIMIT ? ['ip'] : []),
    ];
    if (scopes.length > 0) {
      console.warn(
        JSON.stringify({
          event: 'chat_locked',
          sessionId: session.id,
          scope: scopes.join('+'),
          reason,
        }),
      );
    }
  };

  // Closed after two strikes: fixed message, no model call, nothing else spent.
  const [sessionStrikes, ipStrikes] = await Promise.all([
    readStrikes(strikeKeys.session),
    strikeKeys.ip ? readStrikes(strikeKeys.ip) : Promise.resolve(0),
  ]);
  // A strike store that cannot be read reads as Infinity: that is an outage, not a lockout.
  if (!Number.isFinite(sessionStrikes) || !Number.isFinite(ipStrikes)) {
    return fail('chat_unavailable', 503, { retryAfter: 30 });
  }
  if (sessionStrikes >= SESSION_STRIKE_LIMIT || ipStrikes >= IP_STRIKE_LIMIT) {
    return json({
      reply: lockedReply(context.repFirstName),
      remaining: 0,
      locked: true,
    });
  }

  // What we keep never contains a phone number or email the visitor typed.
  const storedQuestion = redactContacts(message);

  // Known attack phrases: the fixed injection reply, no model call, no claim on the five.
  const attack = preFilter(parsed.data.message);
  if (attack.hit) {
    await strike(`prefilter:${attack.rule}`);
    const reply = fallbackReply(context, 'injection');
    // Not stored: a blocked message must never come back as history. No message text logged.
    console.warn(
      JSON.stringify({ event: 'chat_blocked', sessionId: session.id, rule: attack.rule }),
    );
    return json({
      reply,
      outcome: 'injection',
      remaining: Math.max(0, CHAT_CAP - session.chat_response_count),
    });
  }

  const intent = routeKnownIntent(message, actions);

  // A greeting or thanks is answered with fixed text and spends nothing (§18.1).
  const smallTalk = smallTalkReply(message, context.repFirstName, context.businessName);
  if (smallTalk !== null || intent !== null) {
    // Once the five are used, a greeting must not invite another question.
    const remaining = Math.max(0, CHAT_CAP - session.chat_response_count);
    // A fixed router answer costs nothing, so it is still given once the five are used.
    const reply = intent
      ? intent.reply
      : remaining > 0
        ? smallTalk!
        : capReachedReply(context.repFirstName);
    // Logged like any turn, so the rep reads the whole conversation and the
    // model sees it as context for the next question.
    const { error: logError } = await db.rpc('record_chat_turn', {
      p_session_id: session.id,
      p_question: storedQuestion,
      p_answer: reply,
    });
    if (logError) {
      console.error(
        JSON.stringify({
          event: 'chat_log_failed',
          sessionId: session.id,
          error: logError.message,
        }),
      );
    }
    return json({
      reply,
      remaining,
      ...(intent ? { outcome: intent.outcome, actionId: intent.action ?? undefined } : {}),
    });
  }

  const { data: history, error: historyError } = await db
    .from('chat_messages')
    .select('role, content')
    .eq('session_id', session.id)
    .order('created_at', { ascending: false })
    // A question and its reply share one timestamp; the id keeps them in order.
    .order('id', { ascending: false })
    .limit(HISTORY_TURNS * 2);

  // Never answer without the conversation so far.
  if (historyError) {
    console.error(JSON.stringify({ event: 'chat_history_failed', sessionId: session.id }));
    return fail('chat_unavailable', 502);
  }

  // Turns answered with the injection fallback never go back to the model as history.
  const injectionReply = fallbackReply(context, 'injection');
  const turns: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of (history ?? []).slice().reverse()) {
    const role = m.role as 'user' | 'assistant';
    if (role === 'assistant' && m.content === injectionReply) {
      if (turns.at(-1)?.role === 'user') turns.pop();
      continue;
    }
    turns.push({ role, content: m.content });
  }

  // Split-turn attacks: screen the recent visitor turns joined to the new message.
  const joined = [...turns.filter((t) => t.role === 'user').map((t) => t.content), message].join(
    ' ',
  );
  const split = preFilter(joined);
  const [sessionNow, ipNow] = await Promise.all([
    readStrikes(strikeKeys.session),
    strikeKeys.ip ? readStrikes(strikeKeys.ip) : Promise.resolve(0),
  ]);
  const lockedNow = sessionNow >= SESSION_STRIKE_LIMIT || ipNow >= IP_STRIKE_LIMIT;
  if (lockedNow) {
    return json({ reply: lockedReply(context.repFirstName), remaining: 0, locked: true });
  }
  if (split.hit) {
    await strike(`prefilter_joined:${split.rule}`);
    console.warn(
      JSON.stringify({ event: 'chat_blocked', sessionId: session.id, rule: split.rule }),
    );
    return json({
      reply: injectionReply,
      outcome: 'injection',
      remaining: Math.max(0, CHAT_CAP - session.chat_response_count),
    });
  }

  const messages: ModelMessage[] = [
    ...turns.map((t) => ({ role: t.role, content: redactContacts(t.content) })),
    { role: 'user', content: redactContacts(message) },
  ];

  // §18.1: claim BEFORE the model call, so a burst cannot exceed the cap.
  const { data: used, error: claimError } = await db.rpc('claim_chat_response', {
    p_session_id: session.id,
  });
  if (claimError) {
    console.error(JSON.stringify({ event: 'chat_claim_failed', sessionId: session.id }));
    return fail('chat_unavailable', 502);
  }
  if (used === null) {
    return json({ reply: capReachedReply(context.repFirstName), remaining: 0 });
  }

  const canary = newCanary();
  let reply: ModelReply | null = null;
  let modelFailed = false;
  let refunded = false;
  let failureEvent = 'chat_model_failed';
  try {
    const model = modelFor('chat').model;
    const instructions = chatInstructions(context, canary);
    const output = Output.object({ schema: modelReplySchema });

    // Debit the rep's daily model budget only after screening and claiming a page slot.
    const over = await spendDailyBudget(session.user_id, 'chatAnswers');
    if (over) {
      const { error } = await db.rpc('release_chat_response', { p_session_id: session.id });
      if (error) {
        console.error(JSON.stringify({ event: 'chat_release_failed', sessionId: session.id }));
      }
      // 503: the budget store is down. Retryable, and not the prospect's cap being spent.
      if (over.status === 503) return fail('chat_unavailable', 503, { retryAfter: 60 });
      return json({ reply: capReachedReply(context.repFirstName), remaining: 0 });
    }

    const result = await generateText({
      model,
      instructions,
      messages,
      output,
      abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
    });
    // Reading output can itself throw when structured generation fails.
    failureEvent = 'chat_structured_output_failed';
    reply = parseModelReply(result.output);
  } catch (error) {
    if (NoObjectGeneratedError.isInstance(error)) failureEvent = 'chat_structured_output_failed';
    // No raw provider errors: they may contain visitor data or the prompt.
    modelFailed = true;
  }
  if (!reply) {
    modelFailed = true;
    const { error: releaseError } = await db.rpc('release_chat_response', {
      p_session_id: session.id,
    });
    refunded = !releaseError;
    console.error(JSON.stringify({ event: failureEvent, sessionId: session.id }));
    reply = { outcome: 'unknown', reply: fallbackReply(context), action: null };
  }

  const checked = checkReply(reply, context, canary);
  // The model calling it an injection, or its reply echoing the prompt, is a strike.
  if (!modelFailed && checked.outcome === 'injection') {
    await strike(checked.ok ? 'model_outcome' : 'reply_replaced');
  }
  if (!checked.ok) {
    console.warn(
      JSON.stringify({
        event: 'chat_reply_replaced',
        sessionId: session.id,
        failures: checked.failures.map((f) => f.check),
      }),
    );
  }

  const { error: logError } = await db.rpc('record_chat_turn', {
    p_session_id: session.id,
    p_question: storedQuestion,
    p_answer: checked.text,
  });
  if (logError) {
    console.error(
      JSON.stringify({ event: 'chat_log_failed', sessionId: session.id, error: logError.message }),
    );
  }

  if (!modelFailed && (checked.outcome === 'unknown' || checked.outcome === 'partial')) {
    // Through the RPC: it takes the session's locks and refuses one pending removal.
    const { error } = await db.rpc('record_chat_unanswered', {
      p_session_id: session.id,
      p_question: storedQuestion.trim().slice(0, MAX_QUESTION_CHARS),
    });
    if (error) {
      console.error(JSON.stringify({ event: 'chat_unanswered_failed', sessionId: session.id }));
    }
  }

  return json({
    reply: checked.text,
    outcome: checked.outcome,
    remaining: Math.max(0, CHAT_CAP - used + (modelFailed && refunded ? 1 : 0)),
    ...(checked.actionId ? { actionId: checked.actionId } : {}),
  });
}
