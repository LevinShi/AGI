const CACHE_NAME = 'quota-desk-mobile-v1';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/mobile.css',
  '/mobile.js',
  '/manifest.webmanifest',
  '/domain.js',
  '/catalog.js',
  '/usage-grouping.js',
  '/icon-terracotta.svg',
  '/icon-180.png',
  '/icon-192.png',
  '/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API snapshot responses in Service Worker CacheStorage.
  if (url.pathname.startsWith('/mobile/')) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  if (!STATIC_ASSETS.includes(url.pathname)) return;

  // Network-first for HTML shell, cache-first with background refresh for static assets.
  if (url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then(res => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then(c => c.put(request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(request, copy)).catch(() => {});
        }
        return res;
      });
    })
  );
});
