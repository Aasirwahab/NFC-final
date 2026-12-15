import { shortDate } from '@/lib/rep/board';

/**
 * Where one lead stands: Met, Live, Viewed, Booked. PURE.
 *
 * Every time comes from a column we already store. A step that is reached but has no stored time
 * (an older page, a booking made before we kept the time) is still reached, with `at` null: the
 * bar never invents a time.
 */
export type ProgressStep = {
  key: 'met' | 'live' | 'viewed' | 'booked';
  label: string;
  reached: boolean;
  /** ISO time the step happened, or null when it has not, or when we did not keep the time. */
  at: string | null;
};

export type ProgressInput = {
  registered_at: string;
  card_id: string | null;
  /** The card can show its page (`cardServesPage`); false for an unverified sticker or removed details. */
  card_ok: boolean;
  /** What a tap on the card gets: from `pageAvailability`, the same read the landing page uses. */
  availability: 'no_details' | 'held' | 'ready';
  enrichment_status: string;
  enrichment_completed_at: string | null;
  rep_pitch: string | null;
  rep_pitch_edited_at: string | null;
  pitch_approved_at: string | null;
  pitch_approved_revision: number | null;
  details_revision: number;
  first_viewed_at: string | null;
  /** The active booking (confirmed, rescheduled or marked by hand), or null. */
  booking: { created_at: string | null } | null;
};

export function leadProgress(input: ProgressInput): ProgressStep[] {
  const finished = input.enrichment_status === 'completed' || input.enrichment_status === 'failed';
  const edited = Boolean(input.rep_pitch?.trim());
  const live =
    Boolean(input.card_id) &&
    input.card_ok &&
    input.availability === 'ready' &&
    (edited || finished);
  const liveAt = live
    ? ((edited ? input.rep_pitch_edited_at : null) ??
      // An approval only counts for the run it covered.
      (input.pitch_approved_revision === input.details_revision ? input.pitch_approved_at : null) ??
      input.enrichment_completed_at)
    : null;
  const viewed = Boolean(input.first_viewed_at);
  const booked = input.booking !== null;
  return [
    { key: 'met', label: 'Met', reached: true, at: input.registered_at },
    { key: 'live', label: 'Live', reached: live, at: liveAt },
    { key: 'viewed', label: 'Viewed', reached: viewed, at: input.first_viewed_at },
    { key: 'booked', label: 'Booked', reached: booked, at: input.booking?.created_at ?? null },
  ];
}

/** How many segments are filled: up to the latest step reached, even if an earlier one was skipped. */
export function filledSteps(steps: ProgressStep[]): number {
  let filled = 0;
  steps.forEach((step, index) => {
    if (step.reached) filled = index + 1;
  });
  return filled;
}

function localDate(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(date);
  }
}

/** "14:36" for a time today in the rep's zone, "7 Dec" for another day, "–" for none. */
export function stepTime(at: string | null, now: Date, timeZone: string): string {
  if (!at || !Number.isFinite(Date.parse(at))) return '–';
  const date = new Date(at);
  // Compare whole local dates (with the year), not the yearless "7 Dec" shown.
  if (localDate(date, timeZone) !== localDate(now, timeZone)) return shortDate(date, timeZone);
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  }
}

/** Under each step: its time, a tick when it happened but we kept no time, a dash when it has not. */
export function stepCaption(step: ProgressStep, now: Date, timeZone: string): string {
  // Met shows the day only; the other steps show the clock today and the day otherwise.
  if (step.at && step.key === 'met') return shortDate(step.at, timeZone) || '–';
  if (step.at) return stepTime(step.at, now, timeZone);
  return step.reached ? '✓' : '–';
}
