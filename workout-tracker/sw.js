// Service worker: приложение открывается и работает без интернета.
// Свои файлы и шрифты — «из кэша, а в фоне обновить» (новая версия видна со следующего запуска).
// sql.js — по точной версии, поэтому берётся из кэша без проверок.

const CACHE = 'wt-v3'; // v3 — возврат прежнего дизайна после v2
const SQLJS = 'https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/';
const PRECACHE = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  `${SQLJS}sql-wasm.js`,
  `${SQLJS}sql-wasm.wasm`,
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Серверные функции (уведомления) — всегда из сети, без кэша.
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) return;

  if (url.href.startsWith(SQLJS)) {
    event.respondWith(cacheFirst(request));
  } else if (
    url.origin === self.location.origin
    || url.hostname === 'fonts.googleapis.com'
    || url.hostname === 'fonts.gstatic.com'
  ) {
    event.respondWith(staleWhileRevalidate(event, request));
  }
});

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await (await caches.open(CACHE)).put(request, response.clone());
  return response;
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  const network = fetch(request)
    .then(async (response) => {
      // opaque — CSS Google Fonts, подключённый обычным <link> без CORS
      if (response.ok || response.type === 'opaque') await cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  const response = await network;
  if (response) return response;
  // Нет сети и нет в кэше: для переходов отдаём оболочку приложения.
  if (request.mode === 'navigate') return (await cache.match('./')) ?? Response.error();
  return Response.error();
}

/* ---------- Уведомление о конце отдыха ----------
   Push присылает сервер (api/rest-fire). На iPhone каждый push обязан показать
   уведомление, иначе iOS отзовёт подписку, — поэтому показываем всегда. */

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(self.registration.showNotification(data.title || 'Отдых окончен', {
    body: data.body || 'Пора делать следующий подход',
    tag: data.tag || 'rest',
    renotify: true,
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    data: { url: data.url || './' },
  }));
});

// Нажатие на уведомление открывает приложение на нужной тренировке.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './', self.registration.scope).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) {
        await client.focus();
        if ('navigate' in client) await client.navigate(target).catch(() => {});
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
