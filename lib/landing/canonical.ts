import { isLandingCode, normaliseCode } from '@/lib/domain/codes';

/**
 * Where a card link that is not in canonical form (lower case, spaces, dashes) belongs, query
 * kept; null when it already is canonical or not a code at all. The page's cookies are scoped
 * to the canonical path and cookie paths are case-sensitive.
 */
export function canonicalCardPath(
  raw: string,
  query: Record<string, string | string[] | undefined>,
): string | null {
  const code = normaliseCode(raw);
  if (raw === code || !isLandingCode(code)) return null;
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value])
      qs.append(key, v);
  return `/c/${code}${qs.size ? `?${qs}` : ''}`;
}
