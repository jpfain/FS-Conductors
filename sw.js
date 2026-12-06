const CACHE_NAME = 'fs-conductors-v62-cache-1';
const CACHE_PREFIX = 'fs-conductors-';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './styles.css',
  './js/storage.js',
  './js/app-core.js',
  './js/ui-modals.js',
  './js/cloud-sync.js',
  './js/schedule.js',
  './js/sharing.js',
  './js/change-log.js',
  './js/app-init.js',
  './manual.html',
  './manual-assets/common-tasks-sharing.png',
  './manual-assets/common-tasks-time-location.png',
  './manual-assets/common-tasks-backup.png',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(ASSETS_TO_CACHE.map(async (asset) => {
      try {
        const response = await fetch(new URL(asset, self.location.href), { cache: 'reload' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        await cache.put(asset, response);
      } catch (error) {
        console.warn('Asset precache failed:', asset, error);
      }
    }));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.action === 'skipWaiting') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone()).catch((error) => {
            console.warn('Navigation cache update failed:', request.url, error);
          });
        }
        return response;
      } catch (error) {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        const fallback = await caches.match('./index.html');
        if (fallback) return fallback;
        throw error;
      }
    })());
    return;
  }

  if (request.destination === 'style' || request.destination === 'script' ||
      /\.(?:css|js|png|svg|ico|json|webmanifest)$/.test(new URL(request.url).pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      } catch (error) {
        const cached = await cache.match(request);
        if (cached) return cached;
        throw error;
      }
    })());
  }
});
