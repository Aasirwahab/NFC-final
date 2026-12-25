/** One of three quiet fills for an initials avatar, the same for a name on every screen. */
export function tintOf(key: string): 0 | 1 | 2 {
  let hash = 0;
  for (const char of key.trim().toLowerCase())
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return (hash % 3) as 0 | 1 | 2;
}
