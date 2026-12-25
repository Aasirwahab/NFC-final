import { apiSend } from '@/lib/http/client';

const interaction = { headers: { 'x-page-interaction': '1' } };
const RETURN_IDLE_MS = 30 * 60_000;

export function trackBookingOpen(code: string, enabled: boolean, trusted: boolean) {
  if (enabled && !trusted) return;
  void apiSend(
    `/api/landing/${code}/booking-opened`,
    'POST',
    undefined,
    enabled ? interaction : undefined,
  ).catch(() => {});
}

export function trackPageReturn(code: string, page: Document, previouslyOpened: boolean) {
  // Browser-generated scroll events can also come from scrollIntoView. Listen for
  // wheel, touch and key input, which cover scrolling without counting that case.
  const inputs = ['pointerdown', 'touchstart', 'keydown', 'wheel', 'click'];
  const listener = { capture: true, passive: true };
  let lastActivityAt = Date.now();
  let returning = previouslyOpened;
  const stop = () => {
    for (const type of inputs) page.removeEventListener(type, onInput, listener);
  };
  const onInput = (event: Event) => {
    if (!event.isTrusted || page.visibilityState !== 'visible') return;
    // Wall time includes time spent suspended or in the back-forward cache.
    const now = Date.now();
    const isReturn = returning || now - lastActivityAt >= RETURN_IDLE_MS;
    lastActivityAt = now;
    returning = false;
    if (!isReturn) return;
    void apiSend(`/api/landing/${code}/page-returned`, 'POST', undefined, interaction).catch(
      () => {},
    );
  };
  for (const type of inputs) {
    page.addEventListener(type, onInput, listener);
  }
  return stop;
}
