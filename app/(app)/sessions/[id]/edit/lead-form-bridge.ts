/**
 * Small seams between the Details form and the pieces around it, kept pure so they can be tested.
 */

/** "Yes, that's them" (a sibling of the form) tells the form which name the server now holds. */
export const NAME_CONFIRMED = 'insignar:name-confirmed';

type Confirmed = { sessionId: string; name: string; startedAt: number };

/** `startedAt`: when the confirm request was sent, so a late reply cannot undo newer typing. */
export function announceConfirmedName(
  sessionId: string,
  name: string,
  startedAt: number,
  target: EventTarget = window,
) {
  target.dispatchEvent(
    new CustomEvent<Confirmed>(NAME_CONFIRMED, { detail: { sessionId, name, startedAt } }),
  );
}

/**
 * Calls `onName` for a confirmed name of THIS session, unless the form's name was edited after
 * the confirm request started (`nameEditedAt`): the rep's newer typing wins. Returns the unsubscribe.
 */
export function onConfirmedName(
  sessionId: string,
  nameEditedAt: () => number,
  onName: (name: string) => void,
  target: EventTarget = window,
) {
  const handler = (e: Event) => {
    const c = (e as CustomEvent<Confirmed>).detail;
    if (c?.sessionId === sessionId && nameEditedAt() <= c.startedAt) onName(c.name);
  };
  target.addEventListener(NAME_CONFIRMED, handler);
  return () => target.removeEventListener(NAME_CONFIRMED, handler);
}

/** The "Other" chip: take the rep to the "Shown to them" box and put the cursor in it. */
export function openNote(
  note: { scrollIntoView?: (o: ScrollIntoViewOptions) => void; focus: () => void } | null,
) {
  if (!note) return;
  note.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  note.focus();
}
