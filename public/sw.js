const CACHE = 'meu-espaco-v1';
const SHELL = ['/', '/index.html', '/shim.js', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// App files: network first, cache when offline. API calls are never cached.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request)
      .then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html'))),
  );
});

self.addEventListener('push', (e) => {
  e.waitUntil(
    self.registration.showNotification('Meu espaço · tempo!', {
      body: 'O timer acabou. Hora de mudar: pausa ou foco.',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: 'timer',
      renotify: true,
      requireInteraction: true,
      vibrate: [400, 200, 400],
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
      const c = cs.find((x) => 'focus' in x);
      if (c) { c.navigate('/#foco').catch(() => {}); return c.focus(); }
      return self.clients.openWindow('/#foco');
    }),
  );
});
