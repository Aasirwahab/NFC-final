import 'server-only';
import { LEAD_IDENTITY_COLUMNS, leadLabel } from '@/lib/domain/lead-label';
import { DbReadError, readMany, readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { sendEmail } from '@/lib/email/mailer';
import { hasConversation } from '@/lib/domain/pitch';
import { env } from '@/lib/env';
import type { EventDigestData, EventDigestDeps } from './digest';

/** Production wiring for the event_digest handler: Supabase and Resend. */
export function productionEventDigestDeps(): EventDigestDeps {
  const db = serviceClient();

  return {
    async load(eventId, userId): Promise<EventDigestData | null> {
      const event = readOne(
        'digest event read',
        await db
          .from('events')
          .select('name')
          .eq('id', eventId)
          .eq('user_id', userId)
          .maybeSingle(),
      );
      if (!event) return null;

      const rows = readMany(
        'digest sessions read',
        await db
          .from('sessions')
          .select(
            `id, event_sequence_number, colour_tag, prospect_name, prospect_company, problems, custom_problems, first_viewed_at, linkedin_url, prospect_email, ${LEAD_IDENTITY_COLUMNS}`,
          )
          .eq('event_id', eventId)
          .eq('user_id', userId)
          .eq('status', 'active')
          .is('erasure_requested_at', null)
          .not('card_id', 'is', null)
          .order('event_sequence_number', { ascending: true }),
      );

      const ids = rows.map((s) => s.id);
      const [bookedRes, profileRes, userRes] = await Promise.all([
        // Counted in SQL as distinct booked leads, so duplicate rows cannot inflate it or hit
        // the API row limit.
        ids.length
          ? db.rpc('count_booked_sessions', { p_session_ids: ids })
          : Promise.resolve({ data: 0, error: null }),
        db.from('profiles').select('full_name').eq('id', userId).maybeSingle(),
        // The rep's own sign-in address: the digest is private to them.
        db.auth.admin.getUserById(userId),
      ]);
      if (bookedRes.error) throw new DbReadError('digest bookings read', bookedRes.error.message);
      const booked = bookedRes.data ?? 0;
      const profile = readOne('digest profile read', profileRes);
      const user = readOne('digest user read', userRes);

      const fullName = profile?.full_name?.trim() || 'there';

      return {
        to: user?.user?.email ?? null,
        repFirstName: fullName.split(/\s+/)[0] ?? fullName,
        eventName: event.name,
        handedOut: rows.length,
        opened: rows.filter((s) => s.first_viewed_at).length,
        booked: booked ?? 0,
        needsDetails: rows
          .filter((s) => !hasConversation(s))
          .map((s) => ({
            sequence: s.event_sequence_number,
            colour: s.colour_tag,
            firstName: leadLabel(s),
          })),
        noChannel: rows.filter((s) => hasConversation(s) && !s.linkedin_url && !s.prospect_email)
          .length,
      };
    },
    send: sendEmail,
    appUrl: env.NEXT_PUBLIC_APP_URL,
    log(event, details) {
      console.log(JSON.stringify({ event, ...details }));
    },
  };
}
