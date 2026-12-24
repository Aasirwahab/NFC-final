import { z } from 'zod';
import { isUuid } from '@/lib/domain/ids';
import { PermanentJobError, type JobHandler } from '@/lib/jobs/types';
import { planSend, sendOne, type EngineDeps } from './engine';

/**
 * Autopilot's two jobs. Neither saves a step: a retry must look at the lead as it is now, and the
 * send row itself remembers whether a message has left.
 */
const uuid = z.string().refine(isUuid);
const planPayload = z.object({ session_id: uuid, kind: z.enum(['first', 'nudge']) });
const sendPayload = z.object({ send_id: uuid, version: z.number().int() });

/** How long a plan waits for the page to be written before going ahead with the simple text. */
const DNS_RETRY_SECONDS = 120;
const retriedDns = (context: Parameters<JobHandler>[0]) =>
  (context.job.steps as { retriedDns?: boolean } | null)?.retriedDns === true;

async function retryDns(context: Parameters<JobHandler>[0]) {
  await context.step('retriedDns', 0, async () => true);
  context.defer(DNS_RETRY_SECONDS);
}

const PAGE_WAIT_MS = 30 * 60_000;

export function createAutopilotPlanHandler(deps: EngineDeps): JobHandler {
  return async (context) => {
    const payload = planPayload.safeParse(context.job.payload);
    if (!payload.success) throw new PermanentJobError('autopilot_plan job has no lead');
    const result = await planSend(deps, {
      sessionId: payload.data.session_id,
      userId: context.job.user_id,
      kind: payload.data.kind,
      allowUnknownDns: retriedDns(context),
      waitForPage: deps.now() - Date.parse(context.job.created_at) < PAGE_WAIT_MS,
    });
    if (result.kind === 'dns_retry') await retryDns(context);
    if (result.kind === 'wait') context.defer(120);
  };
}

export function createAutopilotSendHandler(deps: EngineDeps): JobHandler {
  return async (context) => {
    const payload = sendPayload.safeParse(context.job.payload);
    if (!payload.success) throw new PermanentJobError('autopilot_send job has no message');
    const result = await sendOne(deps, {
      sendId: payload.data.send_id,
      userId: context.job.user_id,
      version: payload.data.version,
      allowUnknownDns: retriedDns(context),
      lastTry: context.job.attempts >= context.job.max_attempts,
    });
    if (result.kind === 'dns_retry') await retryDns(context);
    if (result.kind === 'wait') context.defer(result.seconds);
    if (result.kind === 'retry') throw new Error('the mailbox asked to try again later');
  };
}
