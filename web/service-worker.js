// Self-unregistering service worker to clean up any previously installed
// sw-precache worker and its caches so backend routes (such as /log and
// /image) are never intercepted by an SPA navigateFallback.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.registration.unregister())
  );
});
