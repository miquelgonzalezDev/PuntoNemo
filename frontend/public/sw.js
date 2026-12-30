// Service worker — offline support for Finding Nemo (v2).
//
// Strategy:
//   - Navigations:  network-first, falling back to cached app shell.
//   - /assets/:     cache-first (Vite content-hashed immutable bundles).
//   - /textures/ & /icons/ & /data/:
//                   stale-while-revalidate with cache:'no-cache' background
//                   refresh so optimized textures & new catalogue worlds propagate.
//   - /api/:        never cached in SW (live NASA search).

const VERSION = 'nemo-v2';
const SHELL_CACHE   = `${VERSION}-shell`;
const RUNTIME_CACHE = `${VERSION}-runtime`;

const SHELL_URLS = ['/', '/manifest.webmanifest', '/data/planets.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => !k.startsWith(VERSION))
          .map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // SPA navigations: network-first with shell fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }

  // Content-hashed immutable JS/CSS/font bundles: cache-first.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((hit) => {
        if (hit) return hit;
        return fetch(request).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((c) => c.put(request, copy));
          }
          return res;
        });
      }),
    );
    return;
  }

  // Catalogue, unhashed textures & icons: stale-while-revalidate.
  if (
    url.pathname.startsWith('/data/') ||
    url.pathname.startsWith('/textures/') ||
    url.pathname.startsWith('/icons/')
  ) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const refresh = fetch(url.href, { cache: 'no-cache' })
          .then((res) => {
            if (res.ok) cache.put(request, res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || refresh;
      }),
    );
  }
});
