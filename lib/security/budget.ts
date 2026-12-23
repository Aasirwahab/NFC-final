import 'server-only';
import { NextResponse } from 'next/server';
import { alert } from '@/lib/alert';
import { checkDailyBudget } from '@/lib/security/rate-limit';

/**
 * Per-USER daily budgets for work that costs money (model calls, web search,
 * enrichment jobs). Anyone can sign up, so without these a script account could
 * loop a paid route all day. Every budget resets at midnight UTC.
 *
 * Change the numbers here and nowhere else. They are set well above real use
 * (a busy day at an event) and well below what a loop would spend.
 */
export const DAILY_BUDGETS = {
  /** Saving details, regenerating a pitch, confirming a website: each queues an enrichment job. */
  enrichment: { limit: 60, label: 'saving and rewriting pages' },
  /** Photographed business cards (vision model). */
  cardScan: { limit: 60, label: 'card scans' },
  /** Dictated or typed notes read by the chat model. */
  speech: { limit: 80, label: 'voice recaps' },
  noteReading: { limit: 120, label: 'reading notes' },
  /** Company website and LinkedIn searches (paid search calls). */
  lookups: { limit: 200, label: 'searches' },
  /** LinkedIn profile lookups through Apify (paid, per profile). Counted when the call is made. */
  profileLookup: { limit: 30, label: 'profile lookups' },
  /** First drafts of playbook entries (chat model). */
  playbookDraft: { limit: 20, label: 'playbook drafts' },
  /** Follow-up rewrites (Shorter, Friendlier, Mention a point) by the chat model. */
  followupRefine: { limit: 60, label: 'follow-up rewrites' },
  /** Issuing batches of card codes. */
  cardBatch: { limit: 5, label: 'card batches' },
  /** Creating events. */
  eventCreate: { limit: 30, label: 'new events' },
  /**
   * Model-written chat answers on this rep's prospect pages, counted against the
   * page owner. Each page already stops at five; this caps a rep with many cards.
   */
  chatAnswers: { limit: 300, label: 'chat answers' },
} as const;

export type BudgetName = keyof typeof DAILY_BUDGETS;

/** Largest batch of cards a non-staff rep may issue in one call. */
export const MAX_CARDS_PER_BATCH = 100;

/** The sentence shown to the rep. Also what the browser displays. */
export function limitMessage(name: BudgetName): string {
  return `Daily limit reached for ${DAILY_BUDGETS[name].label}. It resets at midnight UTC.`;
}

/**
 * Budgets an authenticated rep spends on their own capture work. When the shared store
 * is down these fall back to a conservative per-instance daily cap instead of a 503, so a
 * Redis outage does not stop a rep mid-event. Prospect-triggered spend (`chatAnswers`) and
 * enrichment stay fail-closed: nobody accountable is on the other end of those.
 */
const REP_FALLBACK: ReadonlySet<BudgetName> = new Set<BudgetName>([
  'cardScan',
  'speech',
  'noteReading',
  'lookups',
  'playbookDraft',
  'followupRefine',
]);

/** Share of the normal daily limit a rep gets, per instance, while the store is down. */
export const OUTAGE_FALLBACK_SHARE = 0.25;

const fallbackUse = new Map<string, number>();
const FALLBACK_MAX_KEYS = 5_000;

/** True while this instance's outage allowance for the rep has room; spends one unit. */
export function spendOutageFallback(userId: string, name: string, limit: number): boolean {
  const cap = limit <= 0 ? 0 : Math.max(1, Math.floor(limit * OUTAGE_FALLBACK_SHARE));
  const id = `${new Date().toISOString().slice(0, 10)}:${name}:${userId}`;
  const used = fallbackUse.get(id) ?? 0;
  if (used >= cap) return false;
  if (fallbackUse.size >= FALLBACK_MAX_KEYS && !fallbackUse.has(id)) fallbackUse.clear();
  fallbackUse.set(id, used + 1);
  return true;
}

const OUTAGE_ALERT_EVERY_MS = 60_000;
const lastOutageAlert = new Map<BudgetName, number>();

/**
 * Spends one unit of `name` for this user. Returns null when the work may go
 * ahead, or the 429 response to send back when the day's budget is used up.
 *
 * Fails CLOSED when Redis is unavailable (503), except the rep capture budgets in
 * REP_FALLBACK, which use a per-instance cap (25% of the limit): these budgets are the only thing between
 * a script account and an unbounded model or search bill. Alerts, at most once a minute
 * per budget per instance. With no Redis configured at all (local, CI) the limiter
 * reports degraded-but-allowed and the work goes ahead. `exempt` is for staff;
 * `failOpen` is for budgets that guard no spend (events, card batches): the store being down
 * then lets the work through, with the alert above as the log.
 */
export async function spendDailyBudget(
  userId: string,
  name: BudgetName,
  options: { exempt?: boolean; failOpen?: boolean; limit?: number } = {},
): Promise<Response | null> {
  if (options.exempt) return null;

  const limit = options.limit ?? DAILY_BUDGETS[name].limit;
  const result = await checkDailyBudget(name, userId, limit);

  if (result.degraded) {
    const now = Date.now();
    if (now - (lastOutageAlert.get(name) ?? 0) >= OUTAGE_ALERT_EVERY_MS) {
      lastOutageAlert.set(name, now);
      alert('budget_limiter_unavailable', { budget: name, failedOpen: result.allowed });
    }
    if (result.allowed) return null;
    // Not spend (an event, a batch of codes): a store outage must not block the rep's work.
    if (options.failOpen) return null;
    if (REP_FALLBACK.has(name)) {
      if (spendOutageFallback(userId, name, limit)) return null;
      return NextResponse.json(
        { error: 'daily_limit', budget: name, message: limitMessage(name) },
        { status: 429, headers: { 'Retry-After': '3600' } },
      );
    }
    return NextResponse.json(
      {
        error: 'budget_unavailable',
        budget: name,
        message: 'This is temporarily unavailable. Please try again in a few minutes.',
      },
      { status: 503, headers: { 'Retry-After': '60' } },
    );
  }

  if (result.allowed) return null;

  // Once per user per day per budget: the first refusal claims a one-token slot.
  const first = await checkDailyBudget(`${name}-alerted`, userId, 1);
  if (first.allowed && !first.degraded) {
    alert('daily_budget_exhausted', { budget: name, limit, userId });
  }

  return NextResponse.json(
    { error: 'daily_limit', budget: name, message: limitMessage(name) },
    { status: 429, headers: { 'Retry-After': String(Math.max(1, result.retryAfter)) } },
  );
}
