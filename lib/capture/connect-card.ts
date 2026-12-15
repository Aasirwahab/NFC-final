import { apiSend } from '@/lib/http/client';
import { isUuid } from '@/lib/domain/ids';

const key = 'insignar:connect-card';
const lifetime = 5 * 60_000;

export type CardConnectionIntent = { id: string; title: string };

// NFC opens the usual card URL, sometimes in a new tab. The rep confirms
// the named destination before the card is linked.
export function startCardConnection(id: string, title: string) {
  try {
    localStorage.setItem(key, JSON.stringify({ id, title, expires: Date.now() + lifetime }));
  } catch {
    // Printed-number entry remains available if browser storage is disabled.
  }
}

export function pendingCardConnection(): CardConnectionIntent | null {
  try {
    const pending = JSON.parse(localStorage.getItem(key) ?? 'null');
    return typeof pending?.id === 'string' &&
      isUuid(pending.id) &&
      typeof pending.title === 'string' &&
      pending.title.trim() &&
      pending.expires > Date.now()
      ? { id: pending.id, title: pending.title }
      : null;
  } catch {
    return null;
  }
}

export function clearCardConnection(id: string) {
  try {
    if (pendingCardConnection()?.id === id) localStorage.removeItem(key);
  } catch {
    // Storage is optional for the NFC handoff.
  }
}

export async function connectLeadCard(id: string, code: string) {
  await apiSend(`/api/sessions/${id}/card`, 'POST', { code });
  clearCardConnection(id);
}
