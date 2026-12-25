import 'server-only';
import { cookies, headers } from 'next/headers';
import { fail, json } from '@/lib/api';
import { env } from '@/lib/env';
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

type PageInteraction = LandingEventType | 'page_returned';

const DEDUPE_SECONDS = 60;

/**
 * Record one prospect-page click as a session event.
 *
 * Excludes the card's owner and bots. Legacy clicks ignore repeats from the same
 * IP within a minute. The answer tells the caller nothing about the code.
 */
export async function recordLandingEvent(
  raw: string,
  type: PageInteraction,
  interaction?: Request,
): Promise<Response> {
  const done = () => json({ ok: true });
  const rightMoment =
    env.RIGHT_MOMENT_ENABLED && (type === 'page_returned' || type === 'booking_opened');
  if (type === 'page_returned' && !rightMoment) return done();
  if (rightMoment && interaction?.headers.get('x-page-interaction') !== '1') return done();

  const code = normaliseCode(raw);
  const requestHeaders = await headers();
  const ip = clientIp(requestHeaders);

  if (!isLandingCode(code)) {
    await checkRateLimit('landingMiss', ip);
    return done();
  }

  const limit = await checkRateLimit('landing', ip);
  if (!limit.allowed) return type === 'page_returned' ? done() : fail('rate_limited', 429);

  if (isNonHumanAgent(requestHeaders.get('user-agent'))) return done();

  // Only a click the page could have offered counts: Book needs the full brief, and
  // LinkedIn is also offered on the holding page. Anything else is a silent miss.
  const gate =
    rightMoment && type === 'booking_opened' ? await pageGate(code, true) : await pageGate(code);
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

  // SQL groups returns and queues at most one booking job. A booking click before
  // the 30-minute mark must leave the next click free to qualify.
  if (!rightMoment) {
    const dedupeKey = `${type.replace('_', '-')}:${session.id}:${ip}`;
    if (!(await claimOnce(dedupeKey, DEDUPE_SECONDS))) return done();
  }

  const args = rightMoment ? { p_session_id: session.id, p_type: type } : null;
  let result = args
    ? await db.rpc('record_right_moment', args)
    : await db.from('session_events').insert({ session_id: session.id, type });
  if (args && result.error?.code === '40001') {
    result = await db.rpc('record_right_moment', args);
  }
  const { error } = result;
  if (error) {
    console.error(
      JSON.stringify({ event: `${type}_failed`, sessionId: session.id, error: error.message }),
    );
  }

  return done();
}
