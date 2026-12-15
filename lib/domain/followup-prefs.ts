/**
 * How a rep likes to follow up (profiles.followup_prefs). PURE and tiny: the prospect page and
 * Save contact read it, so nothing heavy may be imported here.
 *
 * Stored as { v: 1, channels: [up to 3, in order], phone_off }. "Phone off" and "call is not
 * in channels" always agree: the Phone switch adds or removes 'call'.
 */
/**
 * What a rep can pick. 'text' stays a valid stored and requested channel so old data is valid,
 * but it is not offered: SMS lives under "More apps" on Setup.
 */
export const FOLLOWUP_CHANNELS = ['linkedin', 'whatsapp', 'email', 'call'] as const;
export type FollowupChannel = (typeof FOLLOWUP_CHANNELS)[number];
export const MAX_FOLLOWUP_CHANNELS = 3;

export type FollowupPrefs = { v: 1; channels: FollowupChannel[]; phone_off: boolean };

/** What a rep who never answered gets: Phone off. */
export const DEFAULT_FOLLOWUP_PREFS: FollowupPrefs = {
  v: 1,
  channels: ['linkedin', 'whatsapp', 'email'],
  phone_off: true,
};

const isChannel = (value: unknown): value is FollowupChannel =>
  typeof value === 'string' && (FOLLOWUP_CHANNELS as readonly string[]).includes(value);

/** Channels in the rep's order: valid, no repeats, at most 3, no 'call' when the phone is off. */
function clean(values: unknown[], phoneOff: boolean): FollowupChannel[] {
  const seen = new Set<FollowupChannel>();
  for (const value of values) {
    if (isChannel(value) && !(phoneOff && value === 'call')) seen.add(value);
  }
  return [...seen].slice(0, MAX_FOLLOWUP_CHANNELS);
}

/** Whatever is stored, as usable prefs: anything malformed becomes the defaults. */
export function parseFollowupPrefs(raw: unknown): FollowupPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_FOLLOWUP_PREFS;
  const { v, channels, phone_off: phoneOff } = raw as Record<string, unknown>;
  if (v !== 1 || !Array.isArray(channels) || typeof phoneOff !== 'boolean')
    return DEFAULT_FOLLOWUP_PREFS;
  return { v: 1, channels: clean(channels, phoneOff), phone_off: phoneOff };
}

/** The channels a prospect may choose, in the rep's order (never Phone while it is off). */
export function offeredChannels(prefs: FollowupPrefs): FollowupChannel[] {
  return clean(prefs.channels, prefs.phone_off);
}

/** Prefs from what the rep picked, in order. Null when it is not a valid set of 1 to 3. */
export function buildFollowupPrefs(picked: unknown[]): FollowupPrefs | null {
  const channels = clean(picked, false);
  if (channels.length === 0 || channels.length !== picked.length) return null;
  return { v: 1, channels, phone_off: !channels.includes('call') };
}

/** Switch a channel on (at the end) or off. A fourth is refused: the list comes back unchanged. */
export function toggleChannel(channels: FollowupChannel[], channel: FollowupChannel) {
  if (channels.includes(channel)) return channels.filter((c) => c !== channel);
  return channels.length >= MAX_FOLLOWUP_CHANNELS ? channels : [...channels, channel];
}

/** Move a channel one place up (-1) or down (1). Moving past either end changes nothing. */
export function moveChannel(channels: FollowupChannel[], channel: FollowupChannel, by: -1 | 1) {
  const from = channels.indexOf(channel);
  const to = from + by;
  if (from < 0 || to < 0 || to >= channels.length) return channels;
  const next = [...channels];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}
