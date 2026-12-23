// Service worker: offline app shell + offline scorecard, and wicket push notifications.
// - Page navigations: network first, fall back to the cached shell.
// - Built assets (/assets/*, fonts): cache first (file names contain a hash).
// - Leaderboard: network first, cached copy when offline.
// - Match snapshot: not cached here. The page saves its scorecard after every ball (localStorage),
//   which is newer than the last snapshot we fetched.
// - Everything else (/api writes, /ws): never cached.
const VERSION = 'kb-v2';
const SHELL = ['/', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(req, fallbackKey) {
  const cache = await caches.open(VERSION);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(fallbackKey || req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(fallbackKey || req);
    if (hit) return hit;
    throw new Error('offline and not cached');
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(networkFirst(req, '/'));
  } else if (url.pathname.startsWith('/assets/') || SHELL.includes(url.pathname)) {
    e.respondWith(cacheFirst(req));
  } else if (/^\/api\/matches\/[^/]+\/leaderboard$/.test(url.pathname)) {
    e.respondWith(networkFirst(req));
  }
});

// ---- wicket push notifications (bonus) ----
self.addEventListener('push', (e) => {
  let data;
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    data = { title: 'Krikbuzz Live', body: e.data && e.data.text() };
  }
  e.waitUntil(
    self.registration.showNotification(data.title || 'Wicket!', {
      body: data.body || '',
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: data.tag || 'wicket',
      data: { url: '/' },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((list) => {
      for (const c of list) if ('focus' in c) return c.focus();
      return self.clients.openWindow('/');
    }),
  );
});
