import { ApiError } from '@/lib/http/client';
import { CHIPS_SHOWN_IN_CAPTURE } from './chips';
export const OWNER = 'insignar:capture-owner';
const TOPICS = 'insignar:capture-topics:';
export const CLOSED = 'insignar:capture-closed';
export function remembered() {
  try {
    return localStorage.getItem(OWNER);
  } catch {
    return null;
  }
}
export function captureTopics(owner: string, eventId?: string): string[] {
  try {
    const cached: unknown = JSON.parse(
      (eventId && localStorage.getItem(TOPICS + owner + ':' + eventId)) ||
        localStorage.getItem(TOPICS + owner) ||
        '[]',
    );
    return Array.isArray(cached)
      ? cached
          .filter((topic): topic is string => typeof topic === 'string')
          .slice(0, CHIPS_SHOWN_IN_CAPTURE)
      : [];
  } catch {
    return [];
  }
}
export function cacheCaptureTopics(owner: string, topics: string[], eventId?: string) {
  clearOtherCaptureTopics(owner);
  try {
    localStorage.setItem(
      TOPICS + owner + (eventId ? ':' + eventId : ''),
      JSON.stringify(topics.slice(0, CHIPS_SHOWN_IN_CAPTURE)),
    );
  } catch {}
}
export function clearCaptureTopics(owner?: string | null) {
  try {
    const key = owner ? TOPICS + owner : TOPICS;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const name = localStorage.key(i);
      if (name && (owner ? name === key || name.startsWith(key + ':') : name.startsWith(key)))
        localStorage.removeItem(name);
    }
  } catch {}
}
export function clearOtherCaptureTopics(owner: string) {
  try {
    const keep = TOPICS + owner;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(TOPICS) && key !== keep && !key.startsWith(keep + ':'))
        localStorage.removeItem(key);
    }
  } catch {}
}
export async function clearPhone() {
  clearCaptureTopics();
  try {
    localStorage.removeItem(OWNER);
  } catch {}
  window.dispatchEvent(new Event(CLOSED));
  try {
    const channel = new BroadcastChannel(OWNER);
    channel.postMessage(null);
    channel.close();
  } catch {}
  try {
    const registration = await navigator.serviceWorker?.getRegistration('/dashboard');
    if (registration?.scope === new URL('/dashboard', location.origin).href) {
      for (const worker of [registration.installing, registration.waiting, registration.active])
        worker?.postMessage('clear-capture');
      await registration.unregister();
    }
  } catch {}
  try {
    const names = await caches.keys();
    await Promise.all(
      names.filter((n) => n.startsWith('insignar-capture-')).map((n) => caches.delete(n)),
    );
  } catch {}
}
export function remember(owner: string) {
  if (!navigator.onLine) return;
  try {
    localStorage.setItem(OWNER, owner);
  } catch {
    return;
  }
  if (!navigator.serviceWorker) return;
  if (process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_CAPTURE_SHELL !== '1')
    return;
  void navigator.serviceWorker
    .register('/capture-sw.js', { scope: '/dashboard', updateViaCache: 'none' })
    .then((reg) => {
      if (remembered() === owner) reg.active?.postMessage('warm-capture');
      else if (!remembered()) void clearPhone();
    })
    .catch(() => {});
}

export function watchAccount(target: EventTarget, owner: string, reload: () => void) {
  const changed = (event: Event) => {
    const key = (event as StorageEvent).key;
    if ((!key || key === OWNER) && remembered() !== owner) reload();
  };
  const restore = (event: Event) => {
    if ((event as PageTransitionEvent).persisted) reload();
  };
  target.addEventListener('storage', changed);
  target.addEventListener('pageshow', restore);
  return () => {
    target.removeEventListener('storage', changed);
    target.removeEventListener('pageshow', restore);
  };
}
export function accountDenied(error: unknown) {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}
export async function signOutWithDeadline(action: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      action(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Sign out timed out')), 8000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
