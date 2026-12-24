import { NextResponse } from 'next/server';
import { headers } from 'next/headers';
import { isLandingCode, normaliseCode } from '@/lib/domain/codes';
import { pageGate } from '@/lib/db/landing';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

/**
 * GET /api/landing/[code]/status — polled by the "crafting" state (spec §15.1).
 *
 * RETURNS `{status}` AND NOTHING ELSE. No name, no company, no pitch, no note.
 *
 * This route is the reason the landing page does not use Supabase Realtime. That
 * design had the prospect's browser subscribe to the sessions row, which needs an
 * anon-key connection and an RLS policy on the one table holding prospect names,
 * employers and personal notes — punching a hole in §9.2 for a state the prospect
 * almost never sees. A three-second poll of this route returns one string (§16).
 *
 * Keep it that way. Every field added here is a field served to anyone who can
 * guess a code.
 */
export const dynamic = 'force-dynamic';

/** Statuses are never leaked as-is; they are mapped to what the client needs. */
type PublicStatus = 'pending' | 'working' | 'completed' | 'failed' | 'held';

function publicStatus(enrichmentStatus: string): PublicStatus {
  switch (enrichmentStatus) {
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'queued':
    case 'processing':
      return 'working';
    default:
      return 'pending';
  }
}

export async function GET(_request: Request, context: { params: Promise<{ code: string }> }) {
  const { code: raw } = await context.params;
  const code = normaliseCode(raw);

  const ip = clientIp(await headers());
  // Shares the page's miss counter (§22.2): its misses count, but never block a valid code.
  // Per IP and card, so prospects sharing one venue Wi-Fi do not spend each other's polls;
  // the IP-wide cap is the outer bound. A malformed code never mints a per-card key.
  // The IP cap goes first: past it, no per-card key is minted for a flood of random codes.
  const ipLimit = await checkRateLimit('landingStatusIp', ip);
  const limit = !ipLimit.allowed
    ? ipLimit
    : isLandingCode(code)
      ? await checkRateLimit('landingStatus', `ip:${ip}:card:${code}`)
      : ipLimit;

  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'retry-after': String(limit.allowed ? 60 : limit.retryAfter) } },
    );
  }

  // Same generic miss as the page itself: nothing here distinguishes an unknown
  // code from a known card with no live session (§22.2).
  const notFound = () => NextResponse.json({ error: 'not_found' }, { status: 404 });
  const miss = async () => {
    await checkRateLimit('landingMiss', ip);
    return notFound();
  };

  if (!isLandingCode(code)) return miss();

  // The page's own gate: only a held or ready page has a status to report.
  const gate = await pageGate(code);
  // A failed read is not a miss: no 404, no miss spent, and never a guess at the status.
  if (gate.kind === 'unavailable') {
    return NextResponse.json({ error: 'status_unavailable' }, { status: 503 });
  }
  if (gate.kind === 'no_details') {
    // A screen card keeps its portfolio until the prospect chooses to open the page; a
    // physical card's portfolio swaps to the pitch by itself once details exist ('writing').
    return NextResponse.json(
      { status: gate.screenQr ? 'portfolio' : 'writing' },
      { headers: { 'cache-control': 'no-store' } },
    );
  }
  if (gate.kind !== 'held' && gate.kind !== 'ready') return miss();

  return NextResponse.json(
    { status: gate.kind === 'held' ? 'held' : publicStatus(gate.session.enrichment_status) },
    { headers: { 'cache-control': 'no-store' } },
  );
}
