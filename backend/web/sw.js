const SHELL = ['/', '/assets/matdaan.css', '/client/app.js', '/manifest.webmanifest'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open('matdaan-shell-v1').then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;
  event.respondWith((async () => {
    const cache = await caches.open('matdaan-shell-v1');
    try {
      const fresh = await fetch(event.request);
      if (fresh.ok) await cache.put(event.request, fresh.clone());
      return fresh;
    } catch {
      return await cache.match(event.request) || (event.request.mode === 'navigate' ? cache.match('/') : undefined);
    }
  })());
});
