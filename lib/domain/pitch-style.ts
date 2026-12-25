/**
 * How a rep's notes sound. A style changes wording and rhythm only: what the note may say, its
 * shape and every fact check are the same for all of them (lib/enrich/pitch-v14.ts). PURE.
 *
 * The first three ids are the original pitch_tone values, so nobody's saved choice changes.
 */
export const PITCH_STYLE_IDS = ['warm', 'direct', 'formal', 'playful', 'expert', 'mine'] as const;
export type PitchStyle = (typeof PITCH_STYLE_IDS)[number];

/** Longest writing sample a rep may save. The database holds the same limit. */
export const PITCH_SAMPLE_MAX = 600;
/** Fewer words than this show nothing about how someone writes. */
export const PITCH_SAMPLE_MIN_WORDS = 15;

/**
 * `example` is fixed text about one made-up lead (a cafe owner who misses calls at lunch, met by
 * Priya), so a rep hears the difference before choosing. A unit test holds each to the real gate.
 */
export const PITCH_STYLES: Record<PitchStyle, { label: string; hint: string; example: string }> = {
  warm: {
    label: 'Friendly',
    hint: 'Like a good colleague.',
    example:
      "Lunch rush, phone ringing, nobody free to pick up. That's a horrible feeling when you know it's an order. If your number takes texts, try a lunchtime voicemail asking people to text what they'd like. Roughly how many calls do you miss on a busy day?",
  },
  direct: {
    label: 'Straight',
    hint: 'Short. No padding.',
    example:
      'Missed lunch calls are lost orders. If your number takes texts, change the lunchtime voicemail: ask people to text their order. Costs nothing to try. How many calls do you miss on a busy day?',
  },
  formal: {
    label: 'Polished',
    hint: 'Full sentences, professional.',
    example:
      'Orders are being lost because nobody is free to answer the phone at lunchtime. If your number accepts texts, a lunchtime voicemail inviting customers to text their order would be a simple first step. Approximately how many calls do you miss on a busy day?',
  },
  playful: {
    label: 'Light',
    hint: 'A small smile, never a joke at them.',
    example:
      'Phones do have a gift for ringing the second your hands are full of lunch. If your number takes texts, let the voicemail do a shift: ask people to text their order instead. How many calls slip past on a busy day?',
  },
  expert: {
    label: 'Adviser',
    hint: 'Explains the why.',
    example:
      "A caller at lunch wants to order now, so a missed call is usually a lost order rather than a late one. That's why the voicemail matters: if your number takes texts, ask callers to text their order. How many calls do you miss on a busy day?",
  },
  mine: {
    label: 'Like me',
    hint: 'Copies how you write.',
    example: '',
  },
};

export function isPitchStyle(value: unknown): value is PitchStyle {
  return typeof value === 'string' && (PITCH_STYLE_IDS as readonly string[]).includes(value);
}

/** The older prompts know three tones only. The new ids land on the nearest one. */
export function legacyTone(style: PitchStyle): 'warm' | 'direct' | 'formal' {
  if (style === 'direct' || style === 'formal') return style;
  return style === 'expert' ? 'formal' : 'warm';
}

export function sampleIsLongEnough(sample: string | null | undefined): boolean {
  return (sample?.trim().split(/\s+/).filter(Boolean).length ?? 0) >= PITCH_SAMPLE_MIN_WORDS;
}
