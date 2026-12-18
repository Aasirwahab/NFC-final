import type { Niche } from '@/lib/db/rep';
import { NetworkError, SAVE_OFFLINE_MESSAGE, SAVE_SLOW_MESSAGE } from '@/lib/http/client';
import { chipProblemsForAll, keepVisible, MAX_TICKED_PROBLEMS } from '@/lib/capture/chips';

/**
 * Small decisions the capture form makes, kept out of the component so they can be tested.
 * PURE.
 */

/** Longest a save waits for a reply before the rep is told to try again; the card upload may take longer. */
/** The card reader's server limit is 60 s; its upload waits a little less. */
export const SAVE_TIMEOUT_MS = 15_000;
export const CARD_UPLOAD_TIMEOUT_MS = 45_000;

/**
 * "Saved" holds only while the form still says what was saved. Any edit after a save, a scan
 * or note that finishes late, brings the Save button back and turns the draft back on, so
 * "Next card" can never walk away from changes that were not sent. */
export function isSaved(savedJson: string | null, formJson: string): boolean {
  return savedJson !== null && savedJson === formJson;
}

/** What the rep reads when a save fails. A lost connection says the notes are safe. */
export function saveFailureMessage(caught: unknown): string {
  if (caught instanceof NetworkError)
    return caught.timedOut ? SAVE_SLOW_MESSAGE : SAVE_OFFLINE_MESSAGE;
  return caught instanceof Error ? caught.message : 'Could not save. Try again.';
}

/**
 * The lead moved to another event: the areas and chips come from the new event, so a tick from
 * the old one must not linger (a problem the rep cannot see must never feed the pitch).
 * Areas that still exist stay ticked; with none left, the first one applies. Problems whose
 * chip is no longer on screen are dropped.
 */
export function resyncForEvent(
  selected: string[],
  problems: string[],
  niches: Niche[],
  fallback: string[],
): { selected: string[]; problems: string[] } {
  const names = new Set(niches.map((n) => n.name));
  const kept = selected.filter((name) => names.has(name));
  const next = kept.length > 0 ? kept : niches[0] ? [niches[0].name] : [];
  return {
    selected: next,
    problems: keepVisible(problems, chipProblemsForAll(niches, next, fallback)).slice(
      0,
      MAX_TICKED_PROBLEMS,
    ),
  };
}

/**
 * The problems after "Fill from note" adds its picks: only chips on screen, five at most. Also
 * how many were really added, so the message does not claim ticks that were already there or
 * that did not fit.
 */
export function mergeNoteProblems(
  current: string[],
  picked: string[],
  visible: string[],
): { problems: string[]; added: number } {
  const problems = keepVisible([...new Set([...current, ...picked])], visible).slice(
    0,
    MAX_TICKED_PROBLEMS,
  );
  return { problems, added: problems.filter((p) => !current.includes(p)).length };
}

export type SaveStatus = {
  /** What the rep reads beside the Save button; null when there is nothing to say. */
  label: string | null;
  /** "Next card" is offered only once the server has confirmed the save. */
  canMoveOn: boolean;
};

/**
 * The state of a save, in words. A lost connection (`offline`) keeps the rep on this screen:
 * the automatic retry lives here, so moving on would strand the lead. PURE.
 */
export function saveStatus(input: {
  saving: boolean;
  saved: boolean;
  offline: boolean;
}): SaveStatus {
  if (input.saving) return { label: 'Saving…', canMoveOn: false };
  if (input.saved) return { label: 'Saved', canMoveOn: true };
  if (input.offline)
    return {
      label: 'Not saved yet. Stay on this screen: we will retry when you are back online.',
      canMoveOn: false,
    };
  return { label: null, canMoveOn: false };
}

/**
 * After a save fails, write the sent snapshot as the draft only when
 * nothing newer exists: this form has not changed since it was sent, and no other tab has
 * written the shared draft key since the save started.
 */
export function mayWriteFailedDraft(
  formNow: string,
  sent: string,
  storedNow: string | null,
  storedAtStart: string | null,
  closing = false,
): boolean {
  return !closing && formNow === sent && storedNow === storedAtStart;
}
