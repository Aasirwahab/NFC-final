import { after } from 'next/server';
import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { enrichmentDisabled } from '@/lib/ai/models';
import { spendDailyBudget } from '@/lib/security/budget';
import { kickWorkers } from '@/lib/jobs/kick';
import { liveRepSession } from '@/lib/db/rep';
import { type Row } from '@/lib/db/types';
import { captureDuplicate } from '@/lib/capture/duplicate';
import { serviceClient } from '@/lib/db/service';
import {
  failedOnlyOnLinks,
  grandfatherLinks,
  sessionDetailsSchema,
  type SessionDetails,
} from '@/lib/schemas/sessions';
import { CONVERSATION_REQUIRED, hasConversation } from '@/lib/domain/pitch';
import { isUuid } from '@/lib/domain/ids';
import { validScanReceipt } from '@/lib/enrich/email/scan-receipt';
import { emailFinderOn, enqueueEmailFinder } from '@/lib/enrich/email/store';
import { personEnrichOn } from '@/lib/enrich/person/flag';
import type { RepIdentity } from '@/lib/db/server';
import { requestTiming, timed } from '@/lib/telemetry/server';
import { OFFLINE_OWNER_HEADER } from '@/lib/offline/contract';

const revisionedSave = z.object({
  expected_revision: z.int().min(0).max(2_147_483_646),
  save_id: z.uuid(),
});

const EDIT_FIELDS =
  'details_revision, prospect_name, prospect_company, prospect_email, prospect_phone, prospect_website, linkedin_url, niche, problems, custom_problems, memorable_info';

async function missingSession(db: ReturnType<typeof serviceClient>, id: string, owner: string) {
  // Fast lookups can miss a session before the write RPC is reached. Check the
  // service-only markers so the caller also gets the deletion code in this case.
  const { data, error } = await db
    .from('deleted_session_markers')
    .select('session_id')
    .eq('session_id', id)
    .eq('user_id', owner)
    .maybeSingle();
  if (error) throw new Error(`session marker lookup failed: ${error.message}`);
  return data ? fail('lead_deleted', 410) : fail('session_not_found', 404);
}

function kickEnrichmentAfterResponse(sessionId: string) {
  // The minute-by-minute cron handles jobs if the after() kick is missed.
  after(async () => {
    try {
      await kickWorkers();
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'kick_failed',
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  });
}

function queueProfileAfterResponse(userId: string, sessionId: string, linkedinUrl: string | null) {
  if (!personEnrichOn()) return;
  after(async () => {
    try {
      // Loaded here so the save route does not pull the lookup's server code in at import time.
      const { enqueueProfileFetch } = await import('@/lib/enrich/person/deps');
      if (await enqueueProfileFetch(userId, sessionId, linkedinUrl)) await kickWorkers();
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'profile_kick_failed',
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  });
}

type PatchContext = { params: Promise<{ id: string }> };

async function currentDetails(db: ReturnType<typeof serviceClient>, id: string, owner: string) {
  const { data, error } = await db
    .from('sessions')
    .select(EDIT_FIELDS)
    .eq('id', id)
    .eq('user_id', owner)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .maybeSingle();
  if (error) throw new Error('Could not read the current edit');
  return data;
}

export const GET = withRep(async (rep, request, { params }: PatchContext) => {
  const { id } = await params;
  if (!isUuid(id)) return fail('invalid_request', 400);
  if (request.headers.get(OFFLINE_OWNER_HEADER) !== rep.userId) return fail('sign_in', 401);
  const db = serviceClient();
  const current = await currentDetails(db, id, rep.userId);
  if (!current) return missingSession(db, id, rep.userId);
  return json({ current }, { headers: { 'Cache-Control': 'no-store' } });
});

/**
 * PATCH /api/sessions/[id] — add or edit details (spec §15.2).
 *
 * Transitions pending -> queued AND enqueues the enrichment job, in ONE
 * transaction inside save_session_details (§13). A job can never exist for a
 * session that was rolled back, and a saved session can never fail to enqueue.
 *
 * Editing an already-enriched session re-queues it: the lifecycle explicitly
 * allows edit -> regenerate (§10.2). There is no "locked after save".
 */
export const PATCH = timed('save', withRep(saveSession));

async function saveSession(rep: RepIdentity, request: Request, context: PatchContext) {
  const timer = requestTiming();
  const { id } = await context.params;

  if (!isUuid(id)) return fail('invalid_request', 400);
  const owner = request.headers.get(OFFLINE_OWNER_HEADER);
  if (owner !== null && owner !== rep.userId) return fail('sign_in', 401);

  timer?.step('validate');
  const body = await readJson(request);
  const envelope = z
    .object({
      offline: z.unknown().optional(),
      edit: revisionedSave.optional(),
      scan_receipt: z.unknown().optional(),
      capture_run: z.literal(true).optional(),
      join_capture: z.uuid().optional(),
      capture_email_shared: z.literal(true).optional(),
      capture_email_reviewed: z.literal(true).optional(),
    })
    .safeParse(body);
  const metadata = envelope.data?.offline;
  const edit = envelope.data?.edit;
  const offline = owner !== null ? revisionedSave.safeParse(metadata).data : undefined;
  if (
    !envelope.success ||
    (owner !== null && (!offline || edit)) ||
    (owner === null && metadata !== undefined)
  ) {
    return fail('invalid_request', owner === null ? 400 : 422);
  }
  if (envelope.data.join_capture && (!offline || !envelope.data.capture_run))
    return fail('invalid_request', 422);
  const operation = offline ?? edit;
  const joining = offline && envelope.data.join_capture;
  const parsed = sessionDetailsSchema.safeParse(body);
  let details = parsed.success ? parsed.data : null;
  const db = serviceClient();
  if (
    !parsed.success &&
    (!offline || (envelope.data.capture_run && envelope.data.capture_email_shared && !joining))
  ) {
    // A row saved under older rules may hold a LinkedIn link or website that fails today's: an
    // unchanged value is let through so it cannot block an unrelated edit. This rep's own row only.
    if (failedOnlyOnLinks(parsed.error.issues)) {
      const { data: row, error: rowError } = await db
        .from('sessions')
        .select('linkedin_url, prospect_website')
        .eq('id', id)
        .eq('user_id', rep.userId)
        .maybeSingle();
      if (rowError) throw new Error(`session lookup failed: ${rowError.message}`);
      details = grandfatherLinks(body, row);
    }
  }
  if (!details) {
    return fail('invalid_request', offline ? 422 : 400, {
      issues: parsed.error?.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }

  timer?.step('lookup');
  const conversational = hasConversation(details);
  if (!conversational && !offline) {
    const live = await liveRepSession(rep.userId, id);
    if (!live) return missingSession(db, id, rep.userId);
    // A card or tap lead with no topic saves too: research and the pitch just do not start.
  }

  let enqueue = false;
  if (conversational && !enrichmentDisabled()) {
    // A session pending removal (or voided, or another rep's) is refused before the paid
    // budget is spent; save_session_details refuses it again under the row lock.
    const { data: live, error: liveError } = await db
      .from('sessions')
      .select('id, details_revision, details_completed_at')
      .eq('id', id)
      .eq('user_id', rep.userId)
      .eq('status', 'active')
      .is('erasure_requested_at', null)
      .maybeSingle();
    if (liveError) throw new Error(`session lookup failed: ${liveError.message}`);
    // A committed join removes the source. Its save token is checked by the writer.
    if (!live && !joining) return missingSession(db, id, rep.userId);

    // Replays and conflicts go straight to the locked RPC without spending
    // another enrichment allowance. The RPC still validates the live revision.
    if (!operation) {
      // Read the job and the rep's session in one query. An identical retry of
      // a paid revision needs no write, so it cannot race an edit into a free revision.
      const { data: existing, error: existingError } = await db
        .from('jobs')
        .select(
          // Only what the identical-retry check compares, not the row (it carries the research blob).
          'payload_revision:payload->details_revision, sessions!inner(id, details_completed_at, details_revision, prospect_name, prospect_company, prospect_email, prospect_phone, prospect_website, linkedin_url, niche, problems, custom_problems, memorable_info)',
        )
        .eq('session_id', id)
        .eq('type', 'enrich')
        .in('status', ['queued', 'running'])
        .eq('sessions.user_id', rep.userId)
        .eq('sessions.status', 'active')
        .is('sessions.erasure_requested_at', null)
        .limit(1);
      if (existingError) throw new Error(`enrich job lookup failed: ${existingError.message}`);

      const liveJob = existing[0];
      const saved = liveJob?.sessions;
      if (
        !envelope.data.capture_email_reviewed &&
        !envelope.data.capture_email_shared &&
        saved?.details_completed_at &&
        liveJob?.payload_revision === saved.details_revision &&
        Object.entries(details).every(
          ([key, value]) =>
            JSON.stringify(value) === JSON.stringify(saved[key as keyof SessionDetails]),
        )
      ) {
        kickEnrichmentAfterResponse(id);
        return json({ session: saved });
      }
    }
    if (
      live &&
      (!operation ||
        (live.details_revision === operation.expected_revision &&
          (edit || operation.expected_revision !== 0 || !live.details_completed_at)))
    ) {
      // A denial still saves the details and lets the page fall back to its template.
      timer?.step('budget');
      enqueue = (await spendDailyBudget(rep.userId, 'enrichment')) === null;
    }
  }

  timer?.step('save');
  const { capture_email_reviewed, capture_email_shared } = envelope.data;
  const emailReviewed = details.prospect_email && (capture_email_reviewed || capture_email_shared);
  const detailsArgs = {
    p_session_id: id,
    p_user_id: rep.userId,
    p_details: emailReviewed
      ? {
          ...details,
          capture_email_reviewed: !!capture_email_reviewed,
          capture_email_shared: !!capture_email_shared,
        }
      : details,
    p_enqueue: enqueue,
  };
  const saveDetails = async () => {
    if (offline && envelope.data.capture_run) {
      const result = await db.rpc('save_captured_details', {
        ...detailsArgs,
        p_expected_revision: offline.expected_revision,
        p_save_id: offline.save_id,
        p_join: envelope.data.join_capture,
      });
      const resultData = result.data as { session?: Row<'sessions'>; joinedId?: string } | null;
      return {
        session: resultData?.session ?? null,
        joinedId: resultData?.joinedId,
        duplicate: captureDuplicate(resultData),
        error: result.error,
      };
    }
    const result = await db.rpc(
      emailReviewed ? 'save_reviewed_session_details' : 'save_session_details',
      operation
        ? {
            ...detailsArgs,
            p_expected_revision: operation.expected_revision,
            p_offline_save_id: operation.save_id,
            ...(edit ? { p_online_edit: true } : {}),
          }
        : detailsArgs,
    );
    return { session: result.data, error: result.error, duplicate: null, joinedId: undefined };
  };
  let result = await saveDetails();
  if (result.error?.code === '40001' && result.error.message === 'session_card_changed') {
    result = await saveDetails();
  }
  const { session, error, duplicate, joinedId } = result;
  if (duplicate) return fail('duplicate_lead', 409, { duplicate });
  if (error) {
    if (error.code === 'P5A05') return fail('capture_match_changed', 409);
    if (error.code === 'P5A01') return fail('lead_deleted', 410);
    if (error.code === 'P5A03') {
      if (!operation) return fail('lead_changed', 409);
      const current = await currentDetails(db, id, rep.userId);
      if (!current) return missingSession(db, id, rep.userId);
      return fail('lead_changed', 409, { current });
    }
    if (error.code === 'P0001' && error.message === 'details_missing') {
      return fail('invalid_request', offline ? 422 : 400, {
        issues: [{ path: 'custom_problems', message: CONVERSATION_REQUIRED }],
      });
    }
    if ((error.message ?? '').includes('session_not_found')) {
      // An owner may have a removal marker even when the session lookup misses.
      return missingSession(db, id, rep.userId);
    }
    throw new Error(`save_session_details failed: ${error.message}`);
  }

  if (emailFinderOn()) {
    const receipt = envelope.data.scan_receipt;
    const confirmsScan = (lead: {
      prospect_name: string | null;
      prospect_website: string | null;
    }) =>
      typeof receipt === 'string' &&
      validScanReceipt(receipt, rep.userId, id, {
        name: lead.prospect_name,
        website: lead.prospect_website,
      });
    const cardConfirmed = confirmsScan(details);
    if (cardConfirmed || session?.linkedin_url) {
      after(async () => {
        try {
          if (joinedId) {
            const { data: target, error: readError } = await db
              .from('sessions')
              .select('id, details_revision, prospect_name, prospect_website')
              .eq('id', joinedId)
              .eq('user_id', rep.userId)
              .eq('status', 'active')
              .is('erasure_requested_at', null)
              .maybeSingle();
            if (readError) throw new Error('Could not check joined lead');
            if (target && confirmsScan(target) && (await enqueueEmailFinder(rep.userId, target)))
              await kickWorkers();
            return;
          }
          if (!session) return;
          const requireProfile = !cardConfirmed || !confirmsScan(session);
          if (requireProfile && !session.linkedin_url) return;
          if (await enqueueEmailFinder(rep.userId, session, requireProfile)) await kickWorkers();
        } catch {
          console.error(
            JSON.stringify({ event: 'email_finder_enqueue_failed', sessionId: joinedId ?? id }),
          );
        }
      });
    }
  }
  if (joinedId && offline) {
    if (enqueue) kickEnrichmentAfterResponse(joinedId);
    return json({ revision: offline.expected_revision + 1, joinedId });
  }
  if (enqueue) kickEnrichmentAfterResponse(id);
  // T-068: the LinkedIn facts are fetched off the save's critical path and never block it.
  queueProfileAfterResponse(rep.userId, id, details.linkedin_url);
  if (offline) {
    if (!session) throw new Error('save_session_details returned no revision');
    return json({ revision: session.details_revision });
  }
  return json({ session });
}

/**
 * DELETE /api/sessions/[id] — remove a lead completely (spec §23, Phase 7).
 *
 * For "please delete my data" and for a rep removing a lead. The session and
 * everything hanging off it are deleted, bookings included; the card is voided,
 * because it may be in someone's pocket and must never show a second person's
 * page. Irreversible; the UI confirms first.
 */
export const DELETE = withRep(
  async (rep, _request, context: { params: Promise<{ id: string }> }) => {
    const { id } = await context.params;
    if (!isUuid(id)) return fail('not_found', 404);
    const { data, error } = await serviceClient().rpc('delete_session', {
      p_session_id: id,
      p_user_id: rep.userId,
    });
    if (error) throw new Error(`delete_session failed: ${error.message}`);
    if (!data) return fail('session_not_found', 404);
    return json({ ok: true });
  },
);
