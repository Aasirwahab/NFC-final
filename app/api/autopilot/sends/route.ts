import { after } from 'next/server';
import { kickWorkers } from '@/lib/jobs/kick';
import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { BATCH_LIMIT } from '@/lib/autopilot/batch';
import { REP_BODY_MAX, REP_SUBJECT_MAX } from '@/lib/autopilot/message';
import { repAction } from '@/lib/autopilot/service';
import { isUuid } from '@/lib/domain/ids';
import { env } from '@/lib/env';
import { sameOrigin } from '@/lib/security/origin';

const base = {
  sessionId: z.string().refine(isUuid),
  kind: z.enum(['first', 'nudge']).default('first'),
};
const version = z.number().int().min(1);
const schema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('send_all_now'),
      rows: z
        .array(z.object({ sessionId: base.sessionId, version }).strict())
        .min(2)
        .max(BATCH_LIMIT),
    })
    .strict(),
  z.object({ ...base, action: z.enum(['stop', 'hold']), version: version.optional() }).strict(),
  z
    .object({
      ...base,
      action: z.enum([
        'approve',
        'clear',
        'mark_sent',
        'no_reply',
        'release',
        'retry',
        'bounced',
        'correct_email',
        'send_now',
      ]),
      version,
    })
    .strict(),
  z
    .object({
      ...base,
      action: z.literal('edit'),
      version,
      subject: z.string().trim().min(1).max(REP_SUBJECT_MAX),
      body: z.string().trim().min(1).max(REP_BODY_MAX),
    })
    .strict(),
]);

const act = withRep(async (rep, request) => {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  if (parsed.data.action === 'send_all_now') {
    after(() => kickWorkers().catch(() => console.error('autopilot worker kick deferred')));
    let skipped = 0;
    let failed = 0;
    for (const row of parsed.data.rows) {
      try {
        const result = await repAction(rep.userId, { ...row, kind: 'first', action: 'send_now' });
        // These stop every row the same way.
        if (result === 'paused' || result === 'mailbox' || result === 'limit')
          return json({ skipped, failed, stopped: result });
        if (result === 'changed' || result === 'invalid') skipped++;
      } catch {
        failed++;
      }
    }
    return json({ skipped, failed });
  }
  const result = await repAction(rep.userId, parsed.data);
  if (result === 'ok') {
    if (
      [
        'approve',
        'clear',
        'correct_email',
        'edit',
        'no_reply',
        'release',
        'retry',
        'send_now',
      ].includes(parsed.data.action)
    )
      after(() => kickWorkers().catch(() => console.error('autopilot worker kick deferred')));
    return json({ ok: true });
  }
  return fail(result, result === 'gone' ? 404 : 409);
});

/**
 * POST /api/autopilot/sends: one tap on one message. Stop and Hold always work; anything that lets
 * a message go names the version the rep was looking at. 409 `sending` or `sent` means too late.
 */
export async function POST(request: Request) {
  return env.AUTOPILOT_ENABLED ? act(request) : fail('not_found', 404);
}
