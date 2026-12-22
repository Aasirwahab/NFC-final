/* global CAPTURE_BUILD */
const { name, files, page, disabled } = CAPTURE_BUILD;
const prefix = 'insignar-capture-';
let cleared = false;
async function clean(all) {
  for (const key of await caches.keys()) {
    if (key.startsWith(prefix) && (all || key !== name)) await caches.delete(key);
  }
}
async function warm() {
  if (disabled || cleared) return;
  const cache = await caches.open(name);
  try {
    for (const [path, integrity] of Object.entries(files)) {
      if (await cache.match(path)) continue;
      const response = await fetch(path, {
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        integrity,
      });
      if (
        !response.ok ||
        response.redirected ||
        (response.headers.has('vary') && response.headers.get('vary') === '*')
      )
        throw new Error('Missing Capture asset');
      if (cleared) return;
      await cache.put(path, response);
    }
  } finally {
    if (cleared) await caches.delete(name);
  }
}
self.addEventListener('install', (event) => event.waitUntil(warm().then(() => self.skipWaiting())));
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      await clean(disabled);
      if (disabled) await self.registration.unregister();
      else await self.clients.claim();
    })(),
  ),
);
self.addEventListener('message', (event) => {
  if (event.data === 'clear-capture') {
    cleared = true;
    event.waitUntil(Promise.all([clean(true), self.registration.unregister()]));
  } else if (event.data === 'warm-capture') event.waitUntil(warm());
});
self.addEventListener('fetch', (event) => {
  const r = event.request;
  if (
    disabled ||
    cleared ||
    r.method !== 'GET' ||
    r.headers.has('rsc') ||
    r.headers.has('next-router-prefetch') ||
    r.headers.has('next-router-state-tree') ||
    r.headers.has('purpose') ||
    r.headers.has('sec-purpose')
  )
    return;
  const url = new URL(r.url);
  if (url.origin !== self.location.origin || url.search) return;
  const navigate = r.mode === 'navigate' && url.pathname === '/dashboard';
  const asset =
    ['script', 'style'].includes(r.destination) &&
    Object.hasOwn(files, url.pathname) &&
    url.pathname !== page;
  if (!navigate && !asset) return;
  event.respondWith(
    (navigate ? fetch(r) : fetch(r, { cache: 'no-store' })).catch(async (error) => {
      if (cleared || r.signal?.aborted || error?.name === 'AbortError') throw error;
      const response = await caches.match(navigate ? page : url.pathname, { cacheName: name });
      if (!response || cleared || r.signal?.aborted) throw error;
      return response;
    }),
  );
});
