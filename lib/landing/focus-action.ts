import type { PageActionId } from '@/lib/landing/actions';

/** Rows start closed: open the ones around a target, or nothing inside them can be reached. */
export function reveal(target: Element): void {
  for (
    let row = target.closest('details');
    row;
    row = row.parentElement?.closest('details') ?? null
  )
    row.open = true;
}

/** Move to the existing control; activation remains a separate visitor gesture. */
export function focusPageAction(id: PageActionId): void {
  const control = document.getElementById(`page-action-${id}`);
  if (control) reveal(control);
  control?.scrollIntoView({ block: 'center' });
  control?.focus({ preventScroll: true });
}

/** Someone is part-way through the one-field form: an automatic refresh must wait for them. */
export const isTyping = (): boolean => document.querySelector('[data-typing]') !== null;
