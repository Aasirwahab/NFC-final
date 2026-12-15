/**
 * "Did you send it?" after a handoff. PURE.
 *
 * A handoff (call, WhatsApp, email, LinkedIn) arms the prompt. The prompt then needs the rep to
 * actually leave the app (hidden) within a few seconds of the launch, and come back (visible);
 * only that return asks, and only once for that handoff. A tap that never left the page (a link
 * or popup that failed) expires, and a later unrelated app switch never asks.
 */
import { channelLabels, type RequestChannel } from '@/lib/domain/prospect-requests-view';

export type HandoffPhase = 'idle' | 'armed' | 'away';
export type PageEvent = 'handoff' | 'hidden' | 'visible' | 'expire' | 'reset';

/** How long after launching another app the page has to go hidden for the return to count. */
export const HANDOFF_WINDOW_MS = 10_000;

export function nextHandoff(
  phase: HandoffPhase,
  event: PageEvent,
): { phase: HandoffPhase; ask: boolean } {
  switch (event) {
    case 'handoff':
      return { phase: 'armed', ask: false };
    case 'hidden':
      return { phase: phase === 'armed' ? 'away' : phase, ask: false };
    case 'visible':
      return phase === 'away' ? { phase: 'idle', ask: true } : { phase, ask: false };
    case 'expire':
      return { phase: phase === 'armed' ? 'idle' : phase, ask: false };
    default:
      return { phase: 'idle', ask: false };
  }
}

/** "You just came back from your call." / "...from WhatsApp." */
export function sentPromptBack(channel: RequestChannel | null): string {
  if (channel === 'call') return 'You just came back from your call.';
  if (channel === 'text') return 'You just came back from your text.';
  return `You just came back from ${channel ? channelLabels[channel] : 'the app'}.`;
}
