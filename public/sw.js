// Yondr Tasks service worker: fast loads, and nothing else.
//   - Caches the APP SHELL only (the page, its code, styles, fonts and icons), so the app opens at once. Build __BUILD__ (scripts/build-static.mjs puts the build's fingerprint here, so a
//     new build is a new service worker that refreshes the cache).
//   - NEVER caches data: '/api/', '/files/' and '/__staging' go straight to the network, so it can never show one
//     person's tasks to another. Sign-in is respected: the page only shows data the API gives the signed-in person; a
//     signed-out API answer (401) sends the person to the Yondr sign-in.
//   - A page answer that isn't a plain 200 (e.g. a redirect to the sign-in page) is never stored.
//   - Desktop notifications (Web Push, only for people who turned them on): shows what the Worker sent (a title, one
//     line and a link inside this app); a click opens that task or the Inbox in an open Tasks window, or a new one.
const CACHE = 'yondr-tasks-__BUILD__';
const MODULES = '__MODULES__';
// The licensed brand fonts (/fonts/*) are not kept here: the browser's own private HTTP cache holds them.
const SHELL = ['/index.html', '/yondr-type.css?v=__HASH__', '/yondr-ui.css?v=__HASH__', '/yondr-icons.css?v=__HASH__', '/yondr-icons.js?v=__HASH__', '/app.css?v=__HASH__', '/yondr-avatar.js?v=__HASH__',
  '/yondr-shell.js?v=__HASH__', '/app.js?v=__HASH__', '/manifest.webmanifest', '/brand/yondr-dark-green.svg', '/icons/icon-192.png'];
const NETWORK_ONLY = ['/api/', '/files/', '/__staging'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // The shell page needs the session: fetch it with credentials and keep it only if it is a real page.
    await Promise.all([...SHELL, ...MODULES].map(async (url) => {
      try {
        const res = await fetch(url, { credentials: 'same-origin', redirect: 'manual' });
        if (res.ok && res.status === 200) await cache.put(url, res);
      } catch { /* offline during install: filled on first use */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('yondr-tasks-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (NETWORK_ONLY.some((p) => url.pathname.startsWith(p))) return;

  // Pages: the cached shell at once (it holds no data). A new build installs a new service worker with a new shell,
  // so the shell, its code and its styles always come from the same build.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cached = await caches.match('/index.html', { cacheName: CACHE });
      if (cached) return cached;
      try {
        const res = await fetch(req, { redirect: 'manual' });
        if (res.ok && res.status === 200 && (res.headers.get('content-type') || '').includes('text/html')) (await caches.open(CACHE)).put('/index.html', res.clone());
        return res;
      } catch {
        return new Response('<!doctype html><meta charset="utf-8"><title>Offline</title><p>You’re offline. Yondr Tasks needs a connection.</p>', { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }

  // App code, styles, fonts and icons: from this build's cache, else the network (and kept for next time).
  if (/^\/(app\.(js|css)|yondr-type\.css|js\/|brand\/|icons\/|manifest\.webmanifest)/.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req, { ignoreSearch: /^\/js\//.test(url.pathname) });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.status === 200) await cache.put(req, res.clone());
      return res;
    })());
  }
});

self.addEventListener('push', (event) => {
  let m = {};
  try { m = event.data ? event.data.json() : {}; } catch { m = {}; }
  const url = typeof m.url === 'string' && m.url.startsWith('/') && !m.url.startsWith('//') ? m.url : '/inbox';
  event.waitUntil(self.registration.showNotification(String(m.title || 'Yondr Tasks').slice(0, 120), {
    body: String(m.body || '').slice(0, 240), icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: String(m.tag || 'yondr-tasks').slice(0, 64), data: { url },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/inbox', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (win) { await win.focus(); return win.navigate(url).catch(() => win.postMessage({ open: url })); }
    return self.clients.openWindow(url);
  })());
});
