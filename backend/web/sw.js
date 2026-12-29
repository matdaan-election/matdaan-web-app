const SHELL = ['/', '/assets/matdaan.css', '/client/app.js', '/client/workspace.js', '/client/survey.js','/client/search-worker.js', '/client/workspace.css', '/manifest.webmanifest','/assets/fa/css/fontawesome.min.css','/assets/fa/css/regular.min.css','/assets/fa/webfonts/fa-regular-400.woff2'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open('matdaan-shell-v12').then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => event.waitUntil((async () => {
  await Promise.all(['matdaan-shell-v1','matdaan-shell-v2','matdaan-shell-v3','matdaan-shell-v4','matdaan-shell-v5','matdaan-shell-v6','matdaan-shell-v7','matdaan-shell-v8','matdaan-shell-v9','matdaan-shell-v10','matdaan-shell-v11'].map(key=>caches.delete(key)));
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.search || !SHELL.includes(url.pathname) || url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;
  event.respondWith((async () => {
    const cache = await caches.open('matdaan-shell-v12');
    try {
      const fresh = await fetch(event.request);
      if (fresh.status >= 500) { const saved=await cache.match(event.request); if(saved) return saved; }
      if (fresh.ok) await cache.put(event.request, fresh.clone());
      return fresh;
    } catch {
      return await cache.match(event.request) || (event.request.mode === 'navigate' ? cache.match('/') : undefined);
    }
  })());
});
