/**
 * "Reach by" for one lead. PURE: safe to import from browser components.
 *
 * The channel for a lead is, in order: the one the prospect asked for (an open request), the one
 * the rep picked for this lead, then the rep's first enabled channel.
 */
import { offeredChannels, type FollowupPrefs } from '@/lib/domain/followup-prefs';
import { channelLabels, type RequestChannel } from '@/lib/domain/prospect-requests-view';

export function effectiveChannel(input: {
  asked: RequestChannel | null;
  preferred: RequestChannel | null;
  prefs: FollowupPrefs;
}): RequestChannel | null {
  return input.asked ?? input.preferred ?? offeredChannels(input.prefs)[0] ?? null;
}

export type ReachOption = { channel: RequestChannel; label: string; askedNote: string | null };

/**
 * The rows of the Reach by sheet: the rep's enabled channels (at most 3). A channel the prospect
 * asked for that the rep has switched off (a call, with Phone off) is still listed, labelled.
 */
export function reachOptions(prefs: FollowupPrefs, asked: RequestChannel | null, first: string) {
  const channels: RequestChannel[] = offeredChannels(prefs);
  if (asked && !channels.includes(asked)) channels.unshift(asked);
  return channels.map((channel): ReachOption => ({
    channel,
    label: channelLabels[channel],
    askedNote: channel === asked ? `${first} asked for ${channelLabels[channel]}` : null,
  }));
}

/** Shown under the options whenever the prospect asked for a channel. */
export const askedWarning = (first: string, channel: RequestChannel) =>
  `${first} asked for ${channelLabels[channel]}. Only switch if they have agreed to another channel.`;

/** The Home call-ask line: "Best time: ..." only when the prospect gave one. */
export const phoneOffLine = (first: string) =>
  `Phone is off in your channels. ${first} asked for a call, so it stays here.`;

/**
 * Where "Mark as sent" and "Met in person" post. A send with an open ask completes THAT request
 * (so the prospect sees it answered and the lead leaves Reply now); the generic endpoint is for
 * a follow-up nobody asked for.
 */
export function followupPath(
  sessionId: string,
  kind: 'sent' | 'met',
  requestId: string | null,
): string {
  const session = `/api/sessions/${encodeURIComponent(sessionId)}`;
  return kind === 'sent' && requestId
    ? `${session}/requests/${encodeURIComponent(requestId)}/done`
    : `${session}/followup/${kind}`;
}
