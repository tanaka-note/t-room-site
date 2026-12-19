const CACHE_NAME = "t-room-study-log-study-log-5db36a32a844";
const APP_BUILD_ID = "study-log-5db36a32a844";
const STATIC_ASSETS = [
  "/assets/pwa-auto-update.js?v=study-log-5db36a32a844",
  "/study-log/date-wheel.css?v=study-log-5db36a32a844",
  "/study-log/date-wheel.js?v=study-log-5db36a32a844",
  "/study-log/dialog-navigation.js?v=study-log-5db36a32a844",
  "/study-log/passkey-client.js?v=study-log-5db36a32a844",
  "/study-log/selection-wheel.css?v=study-log-5db36a32a844",
  "/study-log/study-images.css?v=study-log-5db36a32a844",
  "/study-log/study-log.css?v=study-log-5db36a32a844",
  "/study-log/study-log.js?v=study-log-5db36a32a844",
  "/study-log/tlain-login.css?v=study-log-5db36a32a844",
  "/study-log/tlain-login.js?v=study-log-5db36a32a844",
  "/study-log/troom-date-picker.css?v=study-log-5db36a32a844",
  "/study-log/troom-date-picker.js?v=study-log-5db36a32a844"
];

const urls = new Set(STATIC_ASSETS.map(path => new URL(path, self.location.origin))
  .filter(url => url.pathname.startsWith('/study-log/') && /\.(?:js|css)$/.test(url.pathname)
    && url.searchParams.get('v') === APP_BUILD_ID).map(url => url.href));

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([self.clients.claim(), caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('t-room-study-log-') && key !== CACHE_NAME).map(key => caches.delete(key))))]));
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !urls.has(event.request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(event.request);
    if (cached) return cached;
    const response = await fetch(event.request);
    if (response.ok && !response.redirected && !/\b(?:no-store|private)\b/i.test(response.headers.get('Cache-Control') || '')) {
      await cache.put(event.request, response.clone()).catch(() => {});
    }
    return response;
  })());
});
