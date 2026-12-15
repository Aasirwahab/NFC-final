import 'server-only';
import { createHash } from 'node:crypto';
import { cookies } from 'next/headers';

export const screenCookieName = (code: string, sessionId: string) =>
  `phone_card_${code}_${sessionId}`;

/** Derive an idempotent session ID from the browser's random scan credential. */
export function screenSessionId(code: string, token: string | undefined): string | null {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const hex = createHash('sha256').update(`phone-card:${code}:${token}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Physical cards retain their existing access rules. A Phone Card needs the winning browser. */
export async function mayOpenCard(
  card: { screen_issued_at: string | null },
  code: string,
  session: { id: string } | null,
): Promise<boolean> {
  if (!card.screen_issued_at) return true;
  if (!session) return false;
  const token = (await cookies()).get(screenCookieName(code, session.id))?.value;
  return screenSessionId(code, token) === session.id;
}
