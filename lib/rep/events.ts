import {
  boardLeadState,
  leadStatus,
  needsAttention,
  type LeadState,
  type LeadStateSession,
} from './board';

export const eventPhases = ['Before', 'Live', 'Follow-up'] as const;

export function eventPhase(
  date: string | null,
  today: string,
): (typeof eventPhases)[number] | null {
  if (!date) return null;
  if (date > today) return 'Before';
  if (date < today) return 'Follow-up';
  return 'Live';
}

const eventDateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatEventDate(date: string | null) {
  const timestamp = date ? Date.parse(date) : NaN;
  return Number.isFinite(timestamp) ? eventDateFormatter.format(timestamp) : 'No date set';
}

/** Why a lead counts toward "to fix", or null when it does not. */
export function attentionReason(state: LeadState): 'review' | 'missing' | 'safe' | 'booked' | null {
  if (!needsAttention(state)) return null;
  switch (leadStatus(state)) {
    case 'Review note':
      return 'review';
    case 'Needs conversation':
      return 'missing';
    case 'Check draft':
      return 'safe';
    case 'Booked':
      return 'booked';
    default:
      return null;
  }
}

export function leadAttentionCounts(states: LeadState[]) {
  const counts = { review: 0, missing: 0, safe: 0, booked: 0 };
  for (const state of states) {
    const reason = attentionReason(state);
    if (reason) counts[reason]++;
  }
  return counts;
}

export function eventCounts(
  sessions: (LeadStateSession & { card_id?: string | null })[],
  reviewBeforeLive: boolean,
) {
  const states: LeadState[] = [];
  const counts = { met: sessions.length, live: 0, viewed: 0, booked: 0 };
  for (const session of sessions) {
    const state = boardLeadState(session, reviewBeforeLive);
    if (session.card_id === null) {
      if (!state.complete) states.push(state);
      continue;
    }
    states.push(state);
    if (
      state.complete &&
      !state.held &&
      (state.edited || state.enrichment === 'completed' || state.enrichment === 'failed')
    )
      counts.live++;
    if (state.viewed) counts.viewed++;
    if (state.booked) counts.booked++;
  }
  return { ...counts, attention: leadAttentionCounts(states) };
}
