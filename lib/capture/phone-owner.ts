export const OWNER = 'insignar:capture-owner';
export const CLOSED = 'insignar:capture-closed';
export function remembered() {
  try {
    return localStorage.getItem(OWNER);
  } catch {
    return null;
  }
}
export async function clearPhone() {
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
