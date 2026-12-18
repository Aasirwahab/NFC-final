import { conversation } from '@/lib/domain/conversation';
import 'server-only';
import { readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { primaryProblem, publicEventName } from '@/lib/domain/pitch';
import type { FollowupData, FollowupDeps } from './handler';

/** Production wiring for the followup handler. */
export function productionFollowupDeps(): FollowupDeps {
  const db = serviceClient();
  return {
    async load(sessionId): Promise<FollowupData | null> {
      const s = readOne(
        'followup session read',
        await db
          .from('sessions')
          .select(
            'status, erasure_requested_at, first_viewed_at, user_id, event_id, prospect_name, linkedin_url, prospect_email, problems, custom_problems',
          )
          .eq('id', sessionId)
          .maybeSingle(),
      );
      // A pending removal: no draft is written about this prospect.
      if (!s || s.erasure_requested_at) return null;

      const [profileRes, businessRes, eventRes] = await Promise.all([
        db.from('profiles').select('full_name').eq('id', s.user_id).maybeSingle(),
        db.from('business_profiles').select('company_name').eq('user_id', s.user_id).maybeSingle(),
        db.from('events').select('name').eq('id', s.event_id).maybeSingle(),
      ]);
      const profile = readOne('followup profile read', profileRes);
      const business = readOne('followup business read', businessRes);
      const event = readOne('followup event read', eventRes);

      return {
        status: s.status,
        firstViewedAt: s.first_viewed_at,
        prospectName: s.prospect_name,
        linkedinUrl: s.linkedin_url,
        prospectEmail: s.prospect_email,
        intent: conversation(s.custom_problems)?.intent,
        problem: primaryProblem({ problems: s.problems, customProblems: s.custom_problems }),
        eventName: publicEventName(event?.name),
        repFullName: profile?.full_name?.trim() || 'the team',
        businessName: business?.company_name ?? null,
      };
    },
    async save(sessionId, channel, text) {
      const { data, error } = await db.rpc('save_followup_draft', {
        p_session_id: sessionId,
        p_channel: channel,
        p_text: text,
      });
      if (error) throw new Error(`save_followup_draft failed: ${error.message}`);
      return Boolean(data);
    },
    log(event, details) {
      console.log(JSON.stringify({ event, ...details }));
    },
  };
}
