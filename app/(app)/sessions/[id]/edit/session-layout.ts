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
// An address can start with digits. Only move it between fields while the other is empty.
export function contactChange(value: string, email: string, phone: string) {
  if (!value) return phone ? { phone: '', email } : { phone, email: '' };
  if (/[^+\d\s().-]/.test(value))
    return {
      email: value,
      phone: !email && value.startsWith(phone) && phone.length < 7 ? '' : phone,
    };
  if (!phone && email && email.startsWith(value)) return { email: value, phone };
  return { phone: value, email };
}
export function tomorrow(now: Date) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9);
}

export function firstUsable<T>(ordered: readonly T[], available: (c: T) => boolean) {
  return ordered.find(available) ?? null;
}
