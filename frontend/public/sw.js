// Service worker — offline support for Finding Nemo.
//
// Strategy (kept deliberately simple — no build-step precache manifest):
//
//   - Navigations:            network-first, falling back to the cached
//                             app shell so the SPA opens offline.
//   - /assets/ (hashed JS/CSS/fonts) and /textures/:
//                             cache-first — these are immutable-ish and
//                             big; never re-download what we already have.
//   - /data/ (catalogue):     stale-while-revalidate — serve the cached
//                             copy instantly, refresh it in the background.
//   - /api/:                  never touched (live NASA search only makes
//                             sense online, and caching it here would
//                             shadow the edge cache semantics).
//
// Bump VERSION whenever the caching logic changes — activation clears
// every cache that doesn't match.

const VERSION = 'nemo-v1';
const SHELL_CACHE   = `${VERSION}-shell`;
const RUNTIME_CACHE = `${VERSION}-runtime`;

const SHELL_URLS = ['/', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => !k.startsWith(VERSION))
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;   // same-origin only
  if (url.pathname.startsWith('/api/')) return;      // live search: no SW

  // SPA navigations: network-first with shell fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put('/', copy));
          return res;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  // Big immutable-ish assets: cache-first.
  if (url.pathname.startsWith('/assets/') ||
      url.pathname.startsWith('/textures/') ||
      url.pathname.startsWith('/icons/')) {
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
      })
    );
    return;
  }

  // Catalogue JSON: stale-while-revalidate.
  if (url.pathname.startsWith('/data/')) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const refresh = fetch(request)
          .then((res) => {
            if (res.ok) cache.put(request, res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || refresh;
      })
    );
  }
});
