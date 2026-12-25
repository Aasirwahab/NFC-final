import 'server-only';
import { hasContact } from '@/lib/capture/lead-validation';
import type { RequestKind } from '@/lib/domain/prospect-requests-view';
import { buildNeedsSummary, needsSummaryTaps } from '@/lib/rep/needs-summary';
import { serviceClient } from './service';
import type { Row } from './types';

/** Optional reads are independent so saved answers and edits still render on a failed read. */
async function optionalRows<T>(query: PromiseLike<{ data: T[] | null; error: unknown }>) {
  try {
    const { data, error } = await query;
    return error ? null : data;
  } catch {
    return null;
  }
}

export async function loadNeedsSummary(
  userId: string,
  session: Row<'sessions'>,
  openRequest: RequestKind | null,
  booked: boolean,
) {
  if (session.user_id !== userId || session.status !== 'active' || session.erasure_requested_at)
    return null;

  const db = serviceClient();
  const id = session.id;
  const events = () =>
    db
      .from('session_events')
      .select('type, occurred_at, sessions!inner(user_id)')
      .eq('session_id', id)
      .eq('sessions.user_id', userId)
      .order('occurred_at', { ascending: false })
      .order('id', { ascending: false });
  const legacyCompletion =
    session.research &&
    typeof session.research === 'object' &&
    !Array.isArray(session.research) &&
    !('plan_details_revision' in session.research) &&
    session.enrichment_status === 'completed' &&
    session.details_completed_at
      ? session.enrichment_completed_at
      : null;
  const [questions, notes, taps, booking, changes] = await Promise.all([
    optionalRows(
      db
        .from('chat_messages')
        .select('content, sessions!inner(user_id)')
        .eq('session_id', id)
        .eq('sessions.user_id', userId)
        .eq('role', 'user')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(16),
    ),
    optionalRows(
      db
        .from('card_leads')
        .select('note')
        .eq('session_id', id)
        .eq('user_id', userId)
        .not('note', 'is', null)
        .order('created_at', { ascending: false })
        .limit(8),
    ),
    optionalRows(events().in('type', needsSummaryTaps).limit(8)),
    booked ? null : optionalRows(events().eq('type', 'booking_opened').limit(1)),
    legacyCompletion
      ? optionalRows(
          events()
            .in('type', ['details_saved', 'website_confirmed', 're_enrich_requested'])
            .limit(1),
        )
      : null,
  ]);

  // Unstamped plans predate F20. Only a completed run after the last saved
  // details and any recorded revision change can prove freshness.
  const legacyPlanCurrent = Boolean(
    legacyCompletion &&
    changes &&
    Date.parse(legacyCompletion) >= Date.parse(session.details_completed_at!) &&
    (!changes[0] || Date.parse(legacyCompletion) > Date.parse(changes[0].occurred_at)),
  );
  return buildNeedsSummary({
    research: session.research,
    revision: session.details_revision,
    legacyPlanCurrent,
    edits: session.needs_summary,
    privateNote: session.memorable_info,
    topics: session.problems,
    picked: session.prospect_picked_problems,
    form: session.prospect_form_answers,
    questions: questions?.map(({ content }) => content) ?? [],
    cardNotes: notes?.flatMap(({ note }) => (note ? [note] : [])) ?? [],
    taps: [...new Set([...(taps ?? []), ...(booking ?? [])].map(({ type }) => type))],
    openRequest,
    booked,
    hasContact: hasContact({
      phone: session.prospect_phone ?? '',
      email: session.prospect_email ?? '',
      linkedin: session.linkedin_url ?? '',
      submittedEmail: session.prospect_submitted_email,
      submittedPhone: session.prospect_submitted_phone,
    }),
  });
}
