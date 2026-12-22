export const captureDraftKey = (sessionId: string) => `insignar:draft:${sessionId}`;

export type CaptureDraft = {
  name: string;
  company: string;
  website: string;
  email: string;
  phone: string;
  linkedin: string;
  niche: string;
  problems: string[];
  customProblems: string;
  /** The rep's own private note about the conversation: kept on this phone only. */
  memorable: string;
};

const FIELD_KEYS = [
  'name',
  'company',
  'website',
  'email',
  'phone',
  'linkedin',
  'niche',
  'problems',
  'customProblems',
  'memorable',
] as const;
type FieldKey = (typeof FIELD_KEYS)[number];

const sameField = (a: unknown, b: unknown) =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x, i) => x === b[i])
    : a === b;

/**
 * Only these fields may be kept on the phone (the private note is the rep's own, on their own phone). Only the fields the rep
 * changed are kept, each with the value it had before (`base`): a draft is "these edits on top
 * of that", so it can later be checked against the server field by field, with no clocks.
 */
export function serializeCaptureDraft(draft: CaptureDraft, baseline: CaptureDraft): string {
  const fields: Record<string, unknown> = {};
  const base: Record<string, unknown> = {};
  for (const k of FIELD_KEYS) {
    if (!sameField(draft[k], baseline[k])) {
      fields[k] = draft[k];
      base[k] = baseline[k];
    }
  }
  return JSON.stringify({ savedAt: Date.now(), fields, base });
}

/** A draft is dropped after this long: it holds a prospect's details. */
export const DRAFT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

const KEYS = [
  'name',
  'company',
  'website',
  'email',
  'phone',
  'linkedin',
  'niche',
  'customProblems',
  'memorable',
] as const;

/** Do two drafts hold the same form values? PURE. */
export function sameDraft(a: CaptureDraft, b: CaptureDraft): boolean {
  return (
    KEYS.every((k) => a[k] === b[k]) &&
    a.problems.length === b.problems.length &&
    a.problems.every((p, i) => p === b.problems[i])
  );
}

/**
 * The values a stored draft holds, with anything missing or odd taken from `base` (what the form
 * showed before). An older draft kept the quick note apart as `line`: it is folded into the note. PURE.
 */
export function draftValues(d: Record<string, unknown>, base: CaptureDraft): CaptureDraft {
  const text = (
    k: 'name' | 'company' | 'website' | 'email' | 'phone' | 'linkedin' | 'memorable',
  ) => (typeof d[k] === 'string' ? (d[k] as string) : base[k]);
  const kept = [d.customProblems, d.line].filter(
    (x): x is string => typeof x === 'string' && x.trim() !== '',
  );
  return {
    name: text('name'),
    company: text('company'),
    website: text('website'),
    email: text('email'),
    phone: text('phone'),
    linkedin: text('linkedin'),
    memorable: text('memorable'),
    niche: typeof d.niche === 'string' && d.niche ? d.niche : base.niche,
    problems: Array.isArray(d.problems)
      ? d.problems.filter((p): p is string => typeof p === 'string')
      : base.problems,
    // A note the rep cleared to nothing stays cleared.
    customProblems:
      kept.length > 0
        ? kept.join('\n')
        : typeof d.customProblems === 'string'
          ? d.customProblems
          : base.customProblems,
  };
}

/**
 * What to bring back from a stored draft, or null for nothing (the caller then deletes it).
 * Recent drafts only. A new-style draft is applied field by field and only where the server
 * still holds the value the rep started from (a three-way check, so a real change on the server
 * wins and a write that touched no details, such as a page rewrite, costs nothing). An older
 * flat draft is applied wherever it differs from the form. No clock is compared. PURE.
 */
export function restorableDraft(
  stored: Record<string, unknown>,
  baseline: CaptureDraft,
  now: number,
): CaptureDraft | null {
  if (draftExpired(stored, now)) return null;
  const out: CaptureDraft = { ...baseline, problems: [...baseline.problems] };
  const target = out as Record<FieldKey, unknown>;
  let changed = false;
  const fields = stored.fields as Record<string, unknown> | undefined;
  const base = stored.base as Record<string, unknown> | undefined;
  if (fields && typeof fields === 'object') {
    for (const k of FIELD_KEYS) {
      if (!(k in fields) || !base || !(k in base)) continue;
      const wanted = k === 'problems' ? asStrings(fields[k]) : asString(fields[k]);
      const started = k === 'problems' ? asStrings(base[k]) : asString(base[k]);
      if (wanted === null || started === null) continue;
      if (!sameField(baseline[k], started)) continue; // the server moved on: its value wins
      if (sameField(wanted, baseline[k])) continue;
      target[k] = wanted;
      changed = true;
    }
  } else {
    const v = draftValues(stored, baseline);
    changed = !sameDraft(v, baseline);
    if (changed) return v;
  }
  return changed ? out : null;
}

const asString = (v: unknown) => (typeof v === 'string' ? v : null);
const asStrings = (v: unknown) =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;

/** True when a stored draft is too old to keep. */
export function draftExpired(stored: Record<string, unknown>, now: number): boolean {
  return typeof stored.savedAt !== 'number' || now - stored.savedAt > DRAFT_MAX_AGE_MS;
}

/**
 * What the autosave does on a pause: nothing right after a save, forget the draft when the form
 * is back to what was saved, otherwise keep it. The same for a new lead and a saved one. PURE.
 */
export function draftAction(input: { saved: boolean; dirty: boolean }): 'skip' | 'clear' | 'write' {
  if (input.saved) return 'skip';
  return input.dirty ? 'write' : 'clear';
}
