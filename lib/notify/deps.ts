import 'server-only';
import { LEAD_IDENTITY_COLUMNS, withLeadIdentity } from '@/lib/domain/lead-label';
import { readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { conversation } from '@/lib/domain/conversation';
import { primaryProblem } from '@/lib/domain/pitch';
import { emailConfigured, sendEmail } from '@/lib/email/mailer';
import { env } from '@/lib/env';
import type { Job } from '@/lib/jobs/types';
import type { NotifyBookingDeps } from './booking';
import type { NotifyTapDeps, TapAlertData } from './tap';

async function claimRightMomentAlert(job: Job): Promise<boolean> {
  if (!env.RIGHT_MOMENT_ENABLED || !job.locked_by || !emailConfigured()) return false;
  return Boolean(
    readOne(
      'rep alert claim',
      await serviceClient().rpc('claim_right_moment_alert', {
        p_job_id: job.id,
        p_worker: job.locked_by,
      }),
    ),
  );
}

/** Production wiring for the notify_tap handler: Supabase and Resend. */
export function productionNotifyTapDeps(): NotifyTapDeps {
  const db = serviceClient();

  return {
    async load(sessionId): Promise<TapAlertData | null> {
      const session = readOne(
        'tap alert session read',
        await db
          .from('sessions')
          .select(
            `status, erasure_requested_at, user_id, event_id, prospect_name, prospect_company, problems, custom_problems, ${LEAD_IDENTITY_COLUMNS}`,
          )
          .eq('id', sessionId)
          .maybeSingle(),
      );
      // A pending removal: no alert until it is restored.
      if (!session || session.erasure_requested_at) return null;

      const identity = withLeadIdentity(session);
      const [profileRes, eventRes, userRes] = await Promise.all([
        db.from('profiles').select('full_name').eq('id', session.user_id).maybeSingle(),
        db.from('events').select('name').eq('id', session.event_id).maybeSingle(),
        // The rep's own sign-in address: the alert is private to them.
        db.auth.admin.getUserById(session.user_id),
      ]);
      const profile = readOne('tap alert profile read', profileRes);
      const event = readOne('tap alert event read', eventRes);
      const user = readOne('tap alert user read', userRes);

      const fullName = profile?.full_name?.trim() || 'there';

      return {
        status: session.status,
        to: user?.user?.email ?? null,
        repFirstName: fullName.split(/\s+/)[0] ?? fullName,
        prospectName: identity.prospect_name,
        prospectCompany: identity.prospect_company,
        problem: primaryProblem({
          problems: session.problems,
          customProblems: session.custom_problems,
        }),
        eventName: event?.name ?? null,
      };
    },
    ...(env.RIGHT_MOMENT_ENABLED ? { claim: claimRightMomentAlert } : {}),
    send: sendEmail,
    appUrl: env.NEXT_PUBLIC_APP_URL,
    log(event, details) {
      console.log(JSON.stringify({ event, ...details }));
    },
  };
}

export function productionNotifyBookingDeps(): NotifyBookingDeps {
  const db = serviceClient();
  return {
    async load(job) {
      if (!job.session_id) return null;
      const [sessionRes, profileRes, userRes] = await Promise.all([
        db
          .from('sessions')
          .select(`prospect_name, problems, custom_problems, ${LEAD_IDENTITY_COLUMNS}`)
          .eq('id', job.session_id)
          .eq('user_id', job.user_id)
          .eq('status', 'active')
          .is('erasure_requested_at', null)
          .maybeSingle(),
        db.from('profiles').select('timezone').eq('id', job.user_id).maybeSingle(),
        db.auth.admin.getUserById(job.user_id),
      ]);
      const session = readOne('booking alert session read', sessionRes);
      const profile = readOne('booking alert profile read', profileRes);
      const user = readOne('booking alert user read', userRes);
      if (!session || !profile) return null;
      const intent = conversation(session.custom_problems);
      const customTopic = primaryProblem({
        problems: [],
        customProblems: intent ? intent.topic : session.custom_problems,
      });
      return {
        name: withLeadIdentity(session).prospect_name,
        topics: customTopic ? [...new Set([...session.problems, customTopic])] : session.problems,
        timezone: profile.timezone,
        to: user?.user?.email ?? null,
      };
    },
    claim: claimRightMomentAlert,
    send: sendEmail,
    appUrl: env.NEXT_PUBLIC_APP_URL,
  };
}
