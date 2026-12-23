export function destinationFor(url: URL) {
  const q = url.searchParams;
  if (url.hash) return url.hash.slice(1);
  if (q.get('recovery') === 'linkedin' || q.get('recovery') === 'searched') return 'linkedin';
  if (q.has('reminder')) return 'follow';
  return q.get('tab') ?? '';
}
export function promote(list: string[], index: number) {
  if (index < 1 || index >= list.length) return list;
  const next = list.slice();
  next.splice(index - 1, 2, list[index]!, list[index - 1]!);
  return next;
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NOT_PHONE = /[^+\d\s().-]/;
/** One box shows the phone, or else the email. What the rep types must stay visible in it. */
export function contactChange(value: string, email: string, phone: string) {
  if (!value) return phone ? { phone: '', email } : { phone, email: '' };
  // A whole address joins a real number; one that was typed over the number replaces it.
  if (EMAIL.test(value))
    return { email: value, phone: NOT_PHONE.test(phone) || value.startsWith(phone) ? '' : phone };
  // Half an address: keep it in the box, and never write it over a stored email.
  if (NOT_PHONE.test(value))
    return phone && email ? { phone: value, email } : { phone: '', email: value };
  if (!phone && email && email.startsWith(value)) return { email: value, phone };
  return { phone: value, email };
}
export function tomorrow(now: Date) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9);
}

export function firstUsable<T>(ordered: readonly T[], available: (c: T) => boolean) {
  return ordered.find(available) ?? null;
}
