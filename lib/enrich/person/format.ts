import type { PersonFacts } from './types';

/** Plain sentences, one fact each, ready for a pitch brief. Empty when there is nothing safe to say. */
export function formatPersonFacts(f: PersonFacts): string[] {
  const out: string[] = [];
  const role = (r: { title: string | null; company: string | null }) =>
    r.title && r.company ? `${r.title} at ${r.company}` : (r.title ?? r.company);
  const now = role({ title: f.title, company: f.company });
  if (now) out.push(`Current role: ${now}`);
  if (f.headline) out.push(`LinkedIn headline: ${f.headline}`);
  const earlier = f.roles
    .map(role)
    .filter((r): r is string => Boolean(r) && r !== now)
    .slice(0, 3);
  if (earlier.length) out.push(`Recent roles: ${earlier.join('; ')}`);
  if (f.country) out.push(`Based in: ${f.country}`);
  return out;
}
