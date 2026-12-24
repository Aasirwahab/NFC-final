import 'server-only';
import { cookies, headers } from 'next/headers';
import { fail, json } from '@/lib/api';
import { pageGate } from '@/lib/db/landing';
import { getRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { REP_DEVICE_COOKIE } from '@/lib/domain/audience';
import { isNonHumanAgent } from '@/lib/domain/bots';
import { isLandingCode, normaliseCode } from '@/lib/domain/codes';
import { claimOnce } from '@/lib/security/once';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

/** Prospect-page clicks worth counting (spec §27 "basic counts"). */
export type LandingEventType =
  | (typeof import('./signals').feedbackSignals)[number][1]
  | (typeof import('./signals').tapSignals)[number][0];

const DEDUPE_SECONDS = 60;

/**
 * Record one prospect-page click as a session event.
 *
 * Same exclusions as a tap (§10.4): the card's owner, bots, and a repeat from the
 * same IP within a minute are not counted. The answer is the same whether or not
 * anything was recorded, so it tells a caller nothing about the code.
 */
export async function recordLandingEvent(raw: string, type: LandingEventType): Promise<Response> {
  const code = normaliseCode(raw);
  const requestHeaders = await headers();
  const ip = clientIp(requestHeaders);
  const done = () => json({ ok: true });

  if (!isLandingCode(code)) {
    await checkRateLimit('landingMiss', ip);
    return done();
  }

  const limit = await checkRateLimit('landing', ip);
  if (!limit.allowed) return fail('rate_limited', 429);

  if (isNonHumanAgent(requestHeaders.get('user-agent'))) return done();

  // Only a click the page could have offered counts: Book needs the full brief, and
  // LinkedIn is also offered on the holding page. Anything else is a silent miss.
  const gate = await pageGate(code);
  const offered =
    gate.kind === 'ready' ||
    (gate.kind === 'held' && type === 'linkedin_opened') ||
    (gate.kind === 'no_details' && type === 'example_opened');
  if (!offered) {
    // 'unavailable' is a failed read (or a rep with no profile), never a miss: it must
    // not spend the visitor's miss budget. 'held' is a page that does exist.
    // A rep's own card shows the example before it has a lead.
    const ownCard = gate.kind === 'no_session' && type === 'example_opened';
    if (gate.kind !== 'held' && gate.kind !== 'unavailable' && !ownCard) {
      await checkRateLimit('landingMiss', ip);
    }
    return done();
  }
  const { session } = gate;
  const db = serviceClient();

  const [rep, cookieStore] = await Promise.all([getRep(), cookies()]);
  if (
    rep?.userId === session.user_id ||
    cookieStore.get(REP_DEVICE_COOKIE)?.value === session.user_id
  ) {
    return done();
  }

  // The key keeps its original "booking-opened" spelling so a deploy does not
  // reset in-flight dedupe windows.
  const dedupeKey = `${type.replace('_', '-')}:${session.id}:${ip}`;
  if (!(await claimOnce(dedupeKey, DEDUPE_SECONDS))) return done();

  const { error } = await db.from('session_events').insert({ session_id: session.id, type });
  if (error) {
    console.error(
      JSON.stringify({ event: `${type}_failed`, sessionId: session.id, error: error.message }),
    );
  }

  return done();
}
