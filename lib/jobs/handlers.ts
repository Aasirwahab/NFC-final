import 'server-only';
import { enrichmentDisabled } from '@/lib/ai/models';
import { autopilotDeps } from '@/lib/autopilot/deps';
import { createAutopilotPlanHandler, createAutopilotSendHandler } from '@/lib/autopilot/handlers';
import { productionEnrichDeps } from '@/lib/enrich/deps';
import { createEnrichHandler } from '@/lib/enrich/pipeline';
import { createProfileFetchHandler } from '@/lib/enrich/person/profile';
import { productionProfileFetchDeps } from '@/lib/enrich/person/deps';
import { emailFinderOn, productionEmailFinder } from '@/lib/enrich/email/store';
import { emailConfigured } from '@/lib/email/mailer';
import { env } from '@/lib/env';
import { productionFollowupDeps } from '@/lib/followup/deps';
import { createFollowupHandler } from '@/lib/followup/handler';
import { createNotifyCardLeadHandler } from '@/lib/notify/card-lead';
import { productionNotifyCardLeadDeps } from '@/lib/notify/card-lead-deps';
import { createNotifyContactHandler } from '@/lib/notify/contact';
import { productionNotifyContactDeps } from '@/lib/notify/contact-deps';
import { createEventDigestHandler } from '@/lib/notify/digest';
import { productionEventDigestDeps } from '@/lib/notify/digest-deps';
import { productionNotifyBookingDeps, productionNotifyTapDeps } from '@/lib/notify/deps';
import { createNotifyBookingHandler } from '@/lib/notify/booking';
import { createNotifyTapHandler } from '@/lib/notify/tap';
import { crmReady } from '@/lib/crm/runtime';
import type { Handlers } from './types';

/**
 * Job handlers, keyed by `jobs.type`. Only the types listed here are ever
 * claimed (claim_jobs filters by type), so a job with no handler waits in the
 * queue untouched rather than being failed and dead-lettered.
 *
 * `enrich` — the Phase 4 pipeline — is registered EXCEPT in production while
 * the pitch model is still the offline mock. The mock proves the plumbing; it
 * cannot write a pitch worth sending. A real prospect must get either a real
 * model's pitch or the designed template (§16), never canned mock text — so on
 * a production deploy with no provider configured, enrich jobs wait and the
 * landing page falls back to the template exactly as it did before Phase 4.
 */
const enrichEnabled = !enrichmentDisabled();

if (!enrichEnabled) {
  console.warn(
    JSON.stringify({
      event: 'enrich_disabled',
      reason: 'production deploy with MODEL_PITCH=mock; prospects get the template pitch',
    }),
  );
}

/**
 * `notify_tap` — "Tom just opened your card" (Phase 5). Always registered: with
 * no Resend key the send is logged and skipped, so it never needs gating.
 */
const notifyTap: Handlers[string] = (context) =>
  createNotifyTapHandler(productionNotifyTapDeps())(context);

const notifyBooking: Handlers[string] = async (context) => {
  if (env.RIGHT_MOMENT_ENABLED && emailConfigured())
    await createNotifyBookingHandler(productionNotifyBookingDeps())(context);
};

/**
 * `event_digest` — the morning-after event email (2026-09-25 review). Always
 * registered, for the same reason as notify_tap.
 */
const eventDigest: Handlers[string] = (context) =>
  createEventDigestHandler(productionEventDigestDeps())(context);

/**
 * `followup` — the no-tap draft (§19.3). A deterministic template, no model call,
 * so it is always registered.
 */
const followup: Handlers[string] = (context) =>
  createFollowupHandler(productionFollowupDeps())(context);

/**
 * The two alert emails need a mail provider. With none configured the job still
 * succeeds (there is nothing to retry), but it says so in the log, like the mailer
 * does for tap alerts and digests, so a missing key never drops alerts silently.
 */
const needsEmail =
  (type: string, run: Handlers[string]): Handlers[string] =>
  async (context) => {
    if (!emailConfigured()) {
      console.warn(
        JSON.stringify({
          event: 'email_skipped',
          reason: 'RESEND_API_KEY or EMAIL_FROM not set',
          job: type,
          jobId: context.job.id,
          sessionId: context.job.session_id,
        }),
      );
      return;
    }
    await run(context);
  };

/** `profile_fetch` — public LinkedIn facts through Apify (T-068). Jobs only exist when APIFY_TOKEN is set. */
const profileFetch: Handlers[string] = (context) =>
  createProfileFetchHandler(productionProfileFetchDeps())(context);

const notifyContact: Handlers[string] = needsEmail('notify_contact', (context) =>
  createNotifyContactHandler(productionNotifyContactDeps())(context),
);

const notifyCardLead: Handlers[string] = needsEmail('notify_card_lead', (context) =>
  createNotifyCardLeadHandler(productionNotifyCardLeadDeps())(context),
);

/**
 * Autopilot's jobs exist only while the switch is on. Off, any already queued wait untouched,
 * so nothing is sent; on again, a message that is hours late gets a new time and a new preview.
 */
const autopilot: Handlers = env.AUTOPILOT_ENABLED
  ? {
      autopilot_sender_check: async (context) => {
        const { senderCheck } = await import('@/lib/mailbox/worker');
        await senderCheck(context);
      },
      autopilot_plan: async (context) => {
        const { checkRecipientDomain } = await import('@/lib/mailbox/worker');
        await createAutopilotPlanHandler({ ...autopilotDeps(), checkDomain: checkRecipientDomain })(
          context,
        );
      },
      autopilot_send: async (context) => {
        const { checkRecipientDomain } = await import('@/lib/mailbox/worker');
        await createAutopilotSendHandler({ ...autopilotDeps(), checkDomain: checkRecipientDomain })(
          context,
        );
      },
    }
  : {};

const emailFinderHandlers: Handlers = emailFinderOn()
  ? {
      email_finder: async (context) => {
        if (context.job.session_id && env.ANYMAIL_FINDER_API_KEY)
          await productionEmailFinder(context.job, env.ANYMAIL_FINDER_API_KEY)(context);
      },
    }
  : {};

const crm: Handlers = crmReady()
  ? {
      crm_sync: async (context) => {
        const { runCrm } = await import('@/lib/crm/worker-store');
        await runCrm(context);
      },
    }
  : {};

export const handlers: Handlers = enrichEnabled
  ? {
      enrich: (context) => createEnrichHandler(productionEnrichDeps())(context),
      notify_tap: notifyTap,
      notify_booking: notifyBooking,
      notify_contact: notifyContact,
      notify_card_lead: notifyCardLead,
      event_digest: eventDigest,
      followup,
      profile_fetch: profileFetch,
      ...autopilot,
      ...emailFinderHandlers,
      ...crm,
    }
  : {
      notify_tap: notifyTap,
      notify_booking: notifyBooking,
      notify_contact: notifyContact,
      notify_card_lead: notifyCardLead,
      event_digest: eventDigest,
      followup,
      profile_fetch: profileFetch,
      ...autopilot,
      ...emailFinderHandlers,
      ...crm,
    };
