import { nameRelation } from '@/lib/lookup/linkedin';

/**
 * Classify the match for display and pitch use. Require a full lead name.
 */
export function profileNameMatch(
  leadName: string | null,
  profileName: string | null,
): 'exact' | 'close' | 'different' {
  const lead = (leadName ?? '').trim();
  const found = (profileName ?? '').trim();
  if (lead.split(/\s+/).length < 2 || !found) return 'different';
  const relation = nameRelation(lead, found);
  if (relation === 'same') return 'exact';
  return relation === 'different' ? 'different' : 'close';
}

/**
 * A canonical profile link safe to hand to the provider: https://www.linkedin.com/in/<slug>
 * with a slug of only letters, digits, "-", "_" and well-formed "%XX" escapes. The decoded
 * slug may hold no slash, backslash, dot, NUL or other control character (no path tricks
 * through the provider's URL handling), and a "%" not followed by two hex digits is refused.
 */
export function isSafeProfileUrl(url: string): boolean {
  const m = /^https:\/\/www\.linkedin\.com\/in\/([A-Za-z0-9\-_%]+)$/.exec(url);
  if (!m) return false;
  const slug = m[1]!;
  if (/%(?![0-9A-Fa-f]{2})/.test(slug)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    return false;
  }
  return !/[/\\.\u0000-\u001f\u007f-\u009f]/.test(decoded);
}

/** Canonical URL used for comparing the submitted and returned profile identities. */
export function canonicalProfileUrl(raw: string | null | undefined): string | null {
  const slug = raw
    ?.trim()
    .toLowerCase()
    .match(
      /^https:\/\/(?:[a-z0-9._-]+\.)?linkedin\.com(?::[0-9]+)?\/in\/([a-z0-9_%-]+)\/?(?:[?#][\s\S]*)?$/,
    )?.[1];
  const url = `https://www.linkedin.com/in/${slug}`;
  return slug && isSafeProfileUrl(url) ? url : null;
}
