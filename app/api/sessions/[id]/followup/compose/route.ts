import { generateText } from 'ai';
import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { chatUsesMock, modelFor } from '@/lib/ai/models';
import { getSessionForRep } from '@/lib/db/rep';
import { listProspectRequests } from '@/lib/db/requests';
import { isUuid } from '@/lib/domain/ids';
import {
  requestChannels,
  sameRequest,
  type RequestSnapshot,
} from '@/lib/domain/prospect-requests-view';
import { env } from '@/lib/env';
import {
  composerChannels,
  composerContacts,
  handoffHref,
  EMAIL_SUBJECT_MAX,
  handoffBlock,
  LINKEDIN_NOTE_MAX,
} from '@/lib/followup/composer';
import {
  aiDraft,
  approvedPoint,
  confirmedLinkedin,
  followupDraftInput,
  modelDraft,
  privateContext,
} from '@/lib/followup/context';
import { mockRevision, refineDraft, refineKinds } from '@/lib/followup/refine';
import { spendRefine } from '@/lib/followup/spend';
import {
  cancelReminder,
  handoffOpen,
  readVersion,
  recordEvent,
  recordHandoff,
  saveVersion,
  setReminder,
  undoReplied,
} from '@/lib/followup/store';
import { sameOrigin } from '@/lib/security/origin';

/**
 * POST /api/sessions/[id]/followup/compose — the composer's writes, one action per request.
 *
 *   ai       { channel }                         store the app's draft for the channel → { version }
 *   own      { channel, body, subject? }         store the rep's own words            → { version }
 *   refine   { versionId, kind }                 rewrite an AI version, checked       → { version } | 422
 *   handoff  { versionId, expectedAsk }          recheck before opening an app, no log → { contacts, ask } | 409 | 422
 *   event    { kind, versionId?, expectedAsk?, handoffId? } handed_off (versionId and expectedAsk; rechecks), not_sent /
 *                                                marked_sent (handoffId; once per hand-off), marked_* → { ok, id }
 *   remind   { versionId, dueAt, timezone }      set the lead's one reminder          → { ok }
 *   unremind {}                                  cancel it                            → { ok }
 *
 * 404 when FOLLOWUP_COMPOSER_ENABLED is off (the kill switch), the lead is not the rep's, or it
 * is pending removal. The rep's own text is stored, never sent to a model.
 */
const channel = z.enum(composerChannels);
const uuid = z.string().refine(isUuid);
const expectedAsk = z
  .object({ id: uuid, channel: z.enum(requestChannels), contact: z.string().min(1).max(254) })
  .strict()
  .nullable();
const YEAR = 366 * 86_400_000;
const validZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('ai'), channel }).strict(),
  z
    .object({
      action: z.literal('own'),
      channel,
      body: z.string().trim().min(1).max(4000),
      subject: z.string().trim().max(EMAIL_SUBJECT_MAX).nullish(),
    })
    .strict(),
  z.object({ action: z.literal('restore'), versionId: uuid }).strict(),
  z.object({ action: z.literal('refine'), versionId: uuid, kind: z.enum(refineKinds) }).strict(),
  z
    .object({
      action: z.literal('event'),
      kind: z.enum(['handed_off', 'not_sent', 'marked_sent', 'marked_replied', 'marked_booked']),
      versionId: uuid.nullish(),
      handoffId: uuid.nullish(),
      expectedAsk: expectedAsk.optional(),
    })
    .strict(),
  z.object({ action: z.literal('handoff'), versionId: uuid, expectedAsk }).strict(),
  z
    .object({
      action: z.literal('remind'),
      versionId: uuid,
      dueAt: z.iso.datetime({ offset: true }),
      timezone: z.string().min(1).max(64).refine(validZone),
    })
    .strict(),
  z.object({ action: z.literal('unremind') }).strict(),
  z.object({ action: z.literal('undo_replied') }).strict(),
]);

/**
 * Right before any hand-off: the lead is still the rep's, live, not opted out, replied or booked
 * (the database says so), and a LinkedIn hand-off goes only to the lead's confirmed profile,
 * returned here so the browser opens exactly that URL.
 */
async function recheckHandoff(
  sessionId: string,
  userId: string,
  versionId: string,
  expected: RequestSnapshot | null,
) {
  const version = await readVersion(sessionId, versionId);
  if (!version) return fail('version_not_found', 404);
  const open = await handoffOpen(sessionId, userId);
  if (open === null) return fail('session_not_found', 404);
  if (open === 'closed') return fail('followup_closed', 409);
  const session = await getSessionForRep(userId, sessionId);
  if (!session || session.status !== 'active') return fail('session_not_found', 404);
  const requests = await listProspectRequests(userId, sessionId);
  const current = requests[0];
  const ask = current
    ? { id: current.id, channel: current.channel, contact: current.contact }
    : null;
  if (!sameRequest(expected, ask)) return fail('ask_changed', 409);
  const linkedin = version.channel === 'linkedin' ? await confirmedLinkedin(sessionId) : null;
  if (version.channel === 'linkedin' && !linkedin)
    return fail('linkedin_unconfirmed', 422, { ask });
  const contacts = composerContacts(session, ask, linkedin);
  const parsedChannel = channel.safeParse(version.channel);
  if (
    !parsedChannel.success ||
    !handoffHref(parsedChannel.data, contacts, version.body, version.subject)
  )
    return fail('contact_unavailable', 422, { ask });
  return { contacts, ask };
}

export const POST = withRep(async (rep, request, context: { params: Promise<{ id: string }> }) => {
  if (!env.FOLLOWUP_COMPOSER_ENABLED) return fail('not_found', 404);
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const input = parsed.data;

  const session = await getSessionForRep(rep.userId, id);
  if (!session || session.status !== 'active') return fail('session_not_found', 404);

  switch (input.action) {
    case 'ai': {
      const draft = aiDraft(
        input.channel,
        await followupDraftInput(rep.userId, session, input.channel === 'email'),
      );
      if (!draft.body) return fail('no_draft', 422);
      const version = await saveVersion({
        sessionId: id,
        userId: rep.userId,
        channel: input.channel,
        origin: 'ai',
        ...draft,
      });
      return version ? json({ version, ...draft }) : fail('session_not_found', 404);
    }
    case 'own': {
      if (input.channel === 'linkedin' && input.body.length > LINKEDIN_NOTE_MAX)
        return fail('too_long', 422);
      const version = await saveVersion({
        sessionId: id,
        userId: rep.userId,
        channel: input.channel,
        origin: 'own',
        body: input.body,
        subject: input.subject ?? null,
      });
      return version ? json({ version }) : fail('session_not_found', 404);
    }
    case 'restore': {
      const base = await readVersion(id, input.versionId);
      if (!base || base.origin !== 'ai') return fail('version_not_found', 404);
      const baseChannel = channel.safeParse(base.channel);
      if (!baseChannel.success) return fail('version_not_found', 404);
      const version = await saveVersion({
        sessionId: id,
        userId: rep.userId,
        channel: baseChannel.data,
        origin: 'ai',
        body: base.body,
        subject: base.subject,
        modelSafe: base.gate_status === 'model_safe',
      });
      return version ? json({ version }) : fail('session_not_found', 404);
    }
    case 'refine': {
      const base = await readVersion(id, input.versionId);
      if (!base) return fail('version_not_found', 404);
      // Own words never reach a model.
      if (base.origin !== 'ai') return fail('own_words', 422);
      const baseChannel = channel.safeParse(base.channel);
      if (!baseChannel.success) return fail('version_not_found', 404);
      const point = approvedPoint();
      if (input.kind === 'mention' && !point) return fail('no_point', 422);
      const limited = await spendRefine(rep.userId);
      if (limited) return limited;

      const draftInput = await followupDraftInput(rep.userId, session);
      const first = (name: string | null) => name?.trim().split(/\s+/)[0] || null;
      const result = await refineDraft(
        {
          kind: input.kind,
          channel: baseChannel.data,
          // Only revisions produced from safe model input have trusted provenance.
          draft:
            base.gate_status === 'model_safe'
              ? base.body
              : modelDraft(baseChannel.data, draftInput),
          prospectFirst: first(draftInput.prospectName),
          repFirst: first(draftInput.repFullName) ?? draftInput.repFullName,
          point,
        },
        privateContext(session),
        async ({ instructions, prompt }) => {
          if (chatUsesMock('rewrite')) return mockRevision({ prompt });
          const { text } = await generateText({
            model: modelFor('rewrite').model,
            instructions,
            prompt,
            abortSignal: AbortSignal.timeout(20_000),
          });
          return text;
        },
      );
      if (!result.ok) {
        if (input.kind === 'shorter' && result.reason.split(',').includes('already_short'))
          return fail('already_short', 422);
        console.warn(
          JSON.stringify({
            event: 'followup_refine_rejected',
            sessionId: id,
            reason: result.reason,
          }),
        );
        return fail('refine_failed', 422);
      }
      if (
        input.kind === 'shorter' &&
        result.text.length < Math.max(120, base.body.trim().length * 0.6)
      )
        return fail('already_short', 422);
      if (handoffBlock(baseChannel.data, result.text, base.subject))
        return fail('refine_failed', 422);
      const version = await saveVersion({
        sessionId: id,
        userId: rep.userId,
        channel: baseChannel.data,
        origin: 'ai',
        body: result.text,
        subject: base.subject,
        modelSafe: true,
      });
      return version
        ? json({ version, body: result.text, subject: base.subject })
        : fail('session_not_found', 404);
    }
    case 'handoff': {
      const checked = await recheckHandoff(id, rep.userId, input.versionId, input.expectedAsk);
      return checked instanceof Response ? checked : json({ ok: true, ...checked });
    }
    case 'event': {
      if (input.kind === 'handed_off') {
        if (!input.versionId || input.expectedAsk === undefined)
          return fail('invalid_request', 400);
        const checked = await recheckHandoff(id, rep.userId, input.versionId, input.expectedAsk);
        if (checked instanceof Response) return checked;
        const event = await recordHandoff(id, rep.userId, input.versionId, input.expectedAsk);
        if (event === 'ask_changed') return fail('ask_changed', 409);
        if (event === 'closed') return fail('followup_closed', 409);
        return event ? json({ ok: true, id: event, ...checked }) : fail('session_not_found', 404);
      }
      const answers = input.kind === 'not_sent' || input.kind === 'marked_sent';
      if (answers && !input.handoffId) return fail('invalid_request', 400);
      const event = await recordEvent(
        id,
        rep.userId,
        input.kind,
        null,
        answers ? (input.handoffId ?? null) : null,
      );
      if (event === 'closed') return fail('followup_closed', 409);
      return event ? json({ ok: true, id: event }) : fail('session_not_found', 404);
    }
    case 'remind': {
      const due = Date.parse(input.dueAt);
      if (due <= Date.now()) return fail('past_reminder', 400);
      if (due > Date.now() + YEAR) return fail('invalid_request', 400);
      const result = await setReminder({
        sessionId: id,
        userId: rep.userId,
        versionId: input.versionId,
        dueAt: new Date(due).toISOString(),
        timezone: input.timezone,
      });
      if (result === 'closed') return fail('followup_closed', 409);
      return result ? json({ ok: true }) : fail('session_not_found', 404);
    }
    case 'unremind':
      return (await cancelReminder(id, rep.userId))
        ? json({ ok: true })
        : fail('session_not_found', 404);
    case 'undo_replied':
      return (await undoReplied(id, rep.userId))
        ? json({ ok: true })
        : fail('followup_closed', 409);
  }
});
