import 'server-only';
import type { Row } from '@/lib/db/types';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { personEnrichOn } from './flag';
import { spendDailyBudget } from '@/lib/security/budget';
import { backupProviders, createApifyProvider } from './apify';
import { CACHE_DAYS, type ProfileFetchDeps } from './profile';
import { canonicalProfileUrl } from './store';
import { profileNameMatch } from './match';
import { factsSchema } from './types';
import { enrichmentDisabled } from '@/lib/ai/models';
import { hasConversation } from '@/lib/domain/pitch';
import { kickWorkers } from '@/lib/jobs/kick';

export function productionProfileFetchDeps(): ProfileFetchDeps {
  const db = serviceClient();
  const check = (what: string, error: { code?: string } | null) => {
    if (error) throw new Error(`profile fetch ${what} failed: ${error.code}`);
  };
  return {
    provider:
      personEnrichOn() && env.APIFY_TOKEN
        ? createApifyProvider({ token: env.APIFY_TOKEN, actor: env.APIFY_PROFILE_ACTOR })
        : null,
    backups:
      personEnrichOn() && env.APIFY_TOKEN && env.APIFY_PROFILE_FALLBACKS
        ? backupProviders(env.APIFY_TOKEN, env.APIFY_PROFILE_ACTOR)
        : [],
    async load(sessionId) {
      const [{ data: row, error }, { data: session, error: sError }] = await Promise.all([
        db
          .from('lead_profile')
          .select('status, url, user_id')
          .eq('session_id', sessionId)
          .maybeSingle(),
        db
          .from('sessions')
          .select('status, prospect_name, linkedin_url, erasure_requested_at')
          .eq('id', sessionId)
          .maybeSingle(),
      ]);
      check('load', error ?? sError);
      if (!row || !session) return null;
      return {
        status: row.status,
        url: row.url,
        userId: row.user_id,
        leadName: session.prospect_name,
        currentUrl: canonicalProfileUrl(session.linkedin_url),
        sessionActive: session.status === 'active' && !session.erasure_requested_at,
      };
    },
    async cached(url, userId) {
      const since = new Date(Date.now() - CACHE_DAYS * 86_400_000).toISOString();
      const { data, error } = await db
        .from('lead_profile')
        .select(
          'profile_name, facts, fetched_at, evidence, sessions!inner(status, erasure_requested_at)',
        )
        .eq('url', url)
        .eq('user_id', userId)
        .eq('status', 'done')
        .eq('sessions.status', 'active')
        .is('sessions.erasure_requested_at', null)
        .gte('fetched_at', since)
        .order('fetched_at', { ascending: false })
        .limit(1);
      check('cache', error);
      const parsed = factsSchema.safeParse(data?.[0]?.facts);
      const row = data?.[0];
      return row && row.fetched_at && parsed.success
        ? {
            profile: {
              name: row.profile_name,
              ...parsed.data,
              ...(row.evidence === 'profile URL matches' ? { profileUrl: url } : {}),
            },
            fetchedAt: row.fetched_at,
          }
        : null;
    },
    async spendBudget(userId) {
      return (await spendDailyBudget(userId, 'profileLookup')) === null;
    },
    async finish(sessionId, url, result) {
      const { data, error } = await db
        .from('lead_profile')
        .update({
          status: result.status,
          profile_name: result.profileName ?? null,
          facts: result.facts ?? {},
          evidence: result.evidence,
          cost_usd: result.costUsd ?? 0,
          fetched_at:
            result.status === 'done' ? (result.fetchedAt ?? new Date().toISOString()) : null,
        })
        .eq('session_id', sessionId)
        .eq('url', url)
        .eq('status', 'queued')
        .select('user_id');
      check('finish', error);
      // Facts found after the first pitch: rewrite it with them (the plan step reads them).
      const owner = data?.[0]?.user_id;
      if (result.match === 'exact' && owner) await requeuePitchForProfile(sessionId, owner);
    },
    log(event, details) {
      console.log(JSON.stringify({ event, ...details }));
    },
  };
}

/**
 * Called after a lead is saved. Never throws and never blocks the save: any failure is
 * logged and the lead is simply not looked up. Returns true when a job was queued.
 */
export async function enqueueProfileFetch(
  userId: string,
  sessionId: string,
  linkedinUrl: string | null | undefined,
): Promise<boolean> {
  try {
    const url = canonicalProfileUrl(linkedinUrl);
    if (!personEnrichOn() || !url) return false;
    const { data, error } = await serviceClient().rpc('enqueue_profile_fetch', {
      p_session_id: sessionId,
      p_user_id: userId,
      p_url: url,
    });
    if (error) throw new Error(error.code ?? error.message);
    return data === true;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'profile_fetch_enqueue_failed',
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
}

/** "Not them? Remove": drops the facts and keeps the link from being looked up again. Owner only. */
export async function removeLeadProfile(userId: string, sessionId: string): Promise<boolean> {
  const { data, error } = await serviceClient().rpc('remove_lead_profile', {
    p_session_id: sessionId,
    p_user_id: userId,
  });
  if (error) throw new Error(`profile remove failed: ${error.code}`);
  return data === true;
}

/** Control and zero-width/bidi format characters out, whitespace collapsed. */
export function cleanProfileName(raw: string | null | undefined): string {
  return (raw ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type ConfirmOutcome = { confirmed: string } | 'not_found' | 'changed';

/**
 * "Yes, that's them": for a CLOSE name match only, sets the lead's name to the profile's own
 * spelling (read from the stored row, never from the client) so the facts become usable.
 * Owner only. 'not_found' when there is no matched profile or the names are not a close match;
 * 'changed' when the lead was edited (or removal requested) between the read and the write, so
 * only the request that really changed the row goes on to re-queue the pitch.
 */
export async function confirmLeadProfileName(
  userId: string,
  sessionId: string,
  onConfirmed?: (
    session: Pick<
      Row<'sessions'>,
      'id' | 'prospect_name' | 'prospect_website' | 'details_revision'
    >,
  ) => void,
): Promise<ConfirmOutcome> {
  const db = serviceClient();
  const [{ data: row, error }, { data: session, error: sError }] = await Promise.all([
    db
      .from('lead_profile')
      .select('profile_name, status, url')
      .eq('session_id', sessionId)
      .eq('user_id', userId)
      .maybeSingle(),
    db
      .from('sessions')
      .select('prospect_name, prospect_company, prospect_website, linkedin_url')
      .eq('id', sessionId)
      .eq('user_id', userId)
      .eq('status', 'active')
      .is('erasure_requested_at', null)
      .maybeSingle(),
  ]);
  if (error || sError) throw new Error(`profile confirm failed: ${(error ?? sError)?.code}`);
  const name = cleanProfileName(row?.profile_name);
  if (!row || !session || row.status !== 'done' || !name || name.length > 120) return 'not_found';
  if (!session.linkedin_url || canonicalProfileUrl(session.linkedin_url) !== row.url)
    return 'not_found';
  if (session.prospect_name === null) return 'not_found';
  if (profileNameMatch(session.prospect_name, name) !== 'close') return 'not_found';
  // Conditional write: only if the name is still what we read and the lead is still live.
  const { data: updated, error: uError } = await db
    .from('sessions')
    .update({ prospect_name: name })
    .eq('id', sessionId)
    .eq('user_id', userId)
    .eq('prospect_name', session.prospect_name)
    .eq('linkedin_url', session.linkedin_url)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .select(
      'id, prospect_name, prospect_company, prospect_website, details_revision, linkedin_url',
    );
  if (uError) throw new Error(`profile confirm failed: ${uError.code}`);
  const confirmed = updated?.[0];
  if (!confirmed) return 'changed';
  if (
    onConfirmed &&
    row.profile_name &&
    confirmed.prospect_company === session.prospect_company &&
    confirmed.prospect_website === session.prospect_website
  ) {
    const { data: saved, error: confirmationError } = await db
      .from('lead_profile')
      .update({
        finder_confirmation: [
          confirmed.prospect_name,
          confirmed.prospect_company,
          confirmed.prospect_website,
          confirmed.linkedin_url,
        ],
      })
      .eq('session_id', sessionId)
      .eq('user_id', userId)
      .eq('status', 'done')
      .eq('url', row.url)
      .eq('profile_name', row.profile_name)
      .select('session_id')
      .maybeSingle();
    if (confirmationError) {
      console.error(JSON.stringify({ event: 'email_finder_confirmation_failed', sessionId }));
    } else if (saved) onConfirmed(confirmed);
  }
  return { confirmed: name };
}

/**
 * Rewrites the pitch after the LinkedIn facts change (found, or removed by the rep), keeping
 * the rep's style request (requeue_enrichment clears it when given null). Only when the plan
 * step is on, since nothing else reads the facts. Never throws; returns whether it re-queued.
 */
export async function requeuePitchForProfile(sessionId: string, userId: string): Promise<boolean> {
  if (!env.PLAN_PITCH_ENABLED || enrichmentDisabled()) return false;
  try {
    const db = serviceClient();
    const { data: live } = await db
      .from('sessions')
      .select('details_completed_at, problems, custom_problems, pitch_guidance')
      .eq('id', sessionId)
      .eq('user_id', userId)
      .maybeSingle();
    if (!live?.details_completed_at || !hasConversation(live)) return false;
    if ((await spendDailyBudget(userId, 'enrichment')) !== null) return false;
    const { error } = await db.rpc('requeue_enrichment', {
      p_session_id: sessionId,
      p_user_id: userId,
      p_guidance: live.pitch_guidance ?? null,
    });
    if (error) throw new Error(error.code ?? 'requeue failed');
    await kickWorkers().catch(() => {});
    return true;
  } catch (error) {
    console.log(
      JSON.stringify({
        event: 'profile_requeue_failed',
        sessionId,
        error: error instanceof Error ? error.message : 'unknown',
      }),
    );
    return false;
  }
}
