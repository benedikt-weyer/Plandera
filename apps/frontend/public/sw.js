/*
 * Service worker: keeps the app shell (pages, scripts, styles, translations,
 * icons) available offline. User data never passes through here: backend
 * requests (/api/*, /ws) are left alone. The offline copy of the data lives
 * in IndexedDB, encrypted, managed by utils/api/offline-backend-impl.ts.
 */

const CACHE = 'plandera-shell-v1';
const SHELL = ['/', '/sign-in', '/settings', '/manifest.webmanifest', '/icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // One page failing to load must not stop the worker from installing.
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // The backend: its answers are handled (and cached, encrypted) by the app itself.
  if ((url.pathname.startsWith('/api/') && url.pathname !== '/api/config') || url.pathname.startsWith('/ws')) return;

  // Content-hashed build output never changes: serve from cache once stored.
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, '/'));
    return;
  }

  // Everything else (RSC payloads, translations, icons, runtime config): fresh when online, cached when not.
  event.respondWith(networkFirst(request));
});

// Reminders are shown by the open app (components/reminder-runner.tsx); a click on one brings it to the front.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window' })
      .then((windows) => (windows[0] ? windows[0].focus() : self.clients.openWindow('/'))),
  );
});

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

async function networkFirst(request, fallbackUrl) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = (await cache.match(request, { ignoreSearch: request.mode === 'navigate' })) ??
      (fallbackUrl ? await cache.match(fallbackUrl) : undefined);
    if (cached) return cached;
    throw error;
  }
}
