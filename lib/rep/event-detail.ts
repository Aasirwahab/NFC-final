import { cardServesPage, pageAvailability } from '@/lib/domain/render-state';
import { boardDate } from './board';
import { leadProgress } from './lead-progress';

type CardRow = Parameters<typeof cardServesPage>[0];

/** The columns of one lead that decide its progress bar (`listEventCountSessions`). */
export type FunnelSession = Omit<Parameters<typeof pageAvailability>[0], 'rep_pitch'> & {
  /** From the query: the rep wrote their own pitch (the text itself is not read here). */
  has_rep_pitch: boolean;
  card_id: string | null;
  cards: CardRow | null;
  first_viewed_at: string | null;
  bookings: { status: string }[];
};

/**
 * People, not percentages: how many leads reached each step of the lead progress bar. PURE.
 *
 * Each lead goes through `leadProgress` with the same inputs as its own screen (the card's
 * `cardServesPage`, the page's `pageAvailability`), so these counts can never disagree with the
 * bars. The step times are not needed here, only whether each step was reached.
 */
export function eventFunnel(sessions: FunnelSession[], reviewBeforeLive: boolean) {
  const funnel = { met: 0, live: 0, viewed: 0, booked: 0, cardFree: 0, held: 0 };
  for (const session of sessions) {
    // The shared readiness logic reads the rep's pitch only to know whether it exists.
    const pitch = session.has_rep_pitch ? 'rep pitch' : null;
    const availability = pageAvailability({ ...session, rep_pitch: pitch }, reviewBeforeLive);
    const cardOk = session.cards ? cardServesPage(session.cards) : false;
    const [met, live, viewed, booked] = leadProgress({
      registered_at: '',
      card_id: session.card_id,
      card_ok: cardOk,
      availability,
      enrichment_status: session.enrichment_status,
      enrichment_completed_at: null,
      rep_pitch: pitch,
      rep_pitch_edited_at: null,
      pitch_approved_at: null,
      pitch_approved_revision: session.pitch_approved_revision,
      details_revision: session.details_revision,
      first_viewed_at: session.first_viewed_at,
      booking: session.bookings.some(
        ({ status }) => status === 'confirmed' || status === 'rescheduled',
      )
        ? { created_at: null }
        : null,
    });
    if (met?.reached) funnel.met++;
    if (live?.reached) funnel.live++;
    if (viewed?.reached) funnel.viewed++;
    if (booked?.reached) funnel.booked++;
    if (!session.card_id) funnel.cardFree++;
    else if (cardOk && availability === 'held') funnel.held++;
  }
  return funnel;
}

/** The funnel's footnotes: only what is true, in the rep's words. */
export function funnelNotes({
  cardFree,
  held,
}: {
  met?: number;
  live?: number;
  cardFree: number;
  held: number;
}): string[] {
  const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);
  return [
    ...(cardFree
      ? [`${cardFree} card-free ${plural(cardFree, 'lead has', 'leads have')} no page yet.`]
      : []),
    ...(held ? [`${held} ${plural(held, 'page is', 'pages are')} held for your review.`] : []),
  ];
}

const HOUR = 3_600_000;

export type HourSlot = {
  /** The clock hour (0-23) the slot starts at, or the first of two when `span` is 2. */
  hour: number;
  span: 1 | 2;
  /** The clock hour the slot ends in (its own hour, or the second of two). */
  endHour: number;
  count: number;
  /** The last slot of a today chart: the hour it is now. */
  current: boolean;
  /** Set only where the same clock hour happens twice that day (clocks going back). */
  zone?: string;
  /** For two hours in one: the zone of the second hour, where it differs from the first. */
  endZone?: string;
};

function zoneParts(timeZone: string) {
  const options = {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'shortOffset',
  } as const;
  const format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone });
  return (ms: number) => {
    const part = (type: string) => format.formatToParts(ms).find((p) => p.type === type)?.value;
    return {
      hour: Number(part('hour')),
      sinceHour: Number(part('minute')) * 60_000 + Number(part('second')) * 1000,
      zone: part('timeZoneName') ?? '',
    };
  };
}

/** Two hours in one: 00-01, 02-03, ... so a long event stays readable. */
function binByTwo(slots: HourSlot[], aligned: boolean): HourSlot[] {
  if (slots.length <= 12) return slots;
  const bins: HourSlot[] = [];
  const pad = aligned && slots[0] && slots[0].hour % 2 === 1 ? 1 : 0;
  for (let i = -pad; i < slots.length; i += 2) {
    const pair = slots.slice(Math.max(0, i), i + 2);
    const [first] = pair;
    if (!first) continue;
    const end = pair.at(-1) ?? first;
    bins.push({
      hour: i < 0 ? first.hour - 1 : first.hour,
      // A last column left with one hour says so ("12:00", not "12:00 to 12:00").
      span: i < 0 || pair.length === 2 ? 2 : 1,
      endHour: end.hour,
      count: pair.reduce((sum, slot) => sum + slot.count, 0),
      current: pair.some((slot) => slot.current),
      ...(first.zone ? { zone: first.zone } : {}),
      ...(end.zone && end !== first ? { endZone: end.zone } : {}),
    });
  }
  return bins;
}

/**
 * Today's registrations by real hour in the rep's timezone, ending at the hour it is now, at
 * least `min` wide. Each slot is one actual hour, so when the clocks go back the repeated hour
 * is two slots (told apart by `zone`).
 */
export function todaySlots(
  registeredAt: string[],
  timeZone: string,
  today: string,
  now: Date,
  min = 6,
): HourSlot[] {
  const at = zoneParts(safeZone(timeZone));
  const hourStart = (ms: number) => ms - at(ms).sinceHour - (ms % 1000);
  const counts = new Map<number, number>();
  for (const iso of registeredAt) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || boardDate(new Date(ms), timeZone) !== today) continue;
    const start = hourStart(ms);
    counts.set(start, (counts.get(start) ?? 0) + 1);
  }
  const last = hourStart(now.getTime());
  const first = Math.min(hourStart(last - (min - 1) * HOUR), ...counts.keys());
  // Step from one local hour start to the next, so a half-hour clock change (Lord Howe) keeps
  // every slot on the same boundaries as the counts.
  const next = (start: number) => Math.max(start + 1000, hourStart(start + HOUR));
  const slots: HourSlot[] = [];
  for (let start = first, end = next(start); start <= last; start = end, end = next(start)) {
    // Named by its last moment: after a half-hour jump the start can be a clock time that never was.
    const label = at(end - 1);
    slots.push({
      hour: label.hour,
      span: 1,
      endHour: label.hour,
      count: counts.get(start) ?? 0,
      current: start === last,
      zone: label.zone,
    });
  }
  const repeated = new Set(
    slots
      .filter((slot, i) => slots.findIndex((o) => o.hour === slot.hour) !== i)
      .map((s) => s.hour),
  );
  return binByTwo(
    slots.map((slot) => (repeated.has(slot.hour) ? slot : { ...slot, zone: undefined })),
    false,
  );
}

/** Every registration by local hour of the day, all dates folded together (past or undated events). */
export function dayHourSlots(registeredAt: string[], timeZone: string, min = 6): HourSlot[] {
  const at = zoneParts(safeZone(timeZone));
  const hourly = Array<number>(24).fill(0);
  for (const iso of registeredAt) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) hourly[at(ms).hour] = (hourly[at(ms).hour] ?? 0) + 1;
  }
  const first = hourly.findIndex((count) => count > 0);
  if (first === -1) return [];
  let from = first;
  let to = hourly.findLastIndex((count) => count > 0);
  while (to - from + 1 < min && (to < 23 || from > 0)) {
    if (to < 23) to++;
    else from--;
  }
  const slots = hourly.slice(from, to + 1).map((count, i): HourSlot => ({
    hour: from + i,
    span: 1,
    endHour: from + i,
    count,
    current: false,
  }));
  return binByTwo(slots, true);
}

function safeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

export const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

/** The line under the chart: what a column is (the hours sit on the chart's axis). */
export function chartFoot(slots: HourSlot[], today: boolean): string {
  const binned = slots[0]?.span === 2;
  return today
    ? binned
      ? 'By 2 hours'
      : 'By hour'
    : `${binned ? 'Local 2-hour blocks' : 'Local hour of day'} · all dates`;
}

/** One slot as text: "09:00, 3 met" (with the zone where an hour repeats, "to 10:00" for 2 hours). */
export function slotText(slot: HourSlot): string {
  const zone = (value?: string) => (value ? ` ${value}` : '');
  const range =
    slot.span === 2
      ? `${hourLabel(slot.hour)}${zone(slot.zone)} to ${hourLabel(slot.endHour)}${zone(slot.endZone)}`
      : `${hourLabel(slot.hour)}${zone(slot.zone)}`;
  return `${range}, ${slot.count} met`;
}
