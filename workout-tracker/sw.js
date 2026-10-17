// Service worker: приложение открывается и работает без интернета.
// Свои файлы и шрифты — «из кэша, а в фоне обновить» (новая версия видна со следующего запуска).
// sql.js — по точной версии, поэтому берётся из кэша без проверок.

const CACHE = 'wt-v2'; // v2 — новый дизайн (UI/UX Pro Max): шрифты и иконки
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
