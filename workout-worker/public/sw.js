const CACHE_NAME = "t-room-workout-workout-9fca2ecadd46";
const APP_BUILD_ID = "workout-9fca2ecadd46";
const STATIC_ASSETS = [
  "/workout/icons/icon-192.png",
  "/workout/icons/icon-512.png",
  "/workout/date-wheel.css?v=workout-9fca2ecadd46",
  "/workout/date-wheel.js?v=workout-9fca2ecadd46",
  "/assets/pwa-auto-update.js?v=workout-9fca2ecadd46",
  "/workout/crypto-vault.js?v=workout-9fca2ecadd46",
  "/workout/dialog-navigation.js?v=workout-9fca2ecadd46",
  "/workout/manifest.webmanifest?v=workout-9fca2ecadd46",
  "/workout/passkey-client.js?v=workout-9fca2ecadd46",
  "/workout/pwa-install.js?v=workout-9fca2ecadd46",
  "/workout/selection-wheel.css?v=workout-9fca2ecadd46",
  "/workout/tlain-login.css?v=workout-9fca2ecadd46",
  "/workout/tlain-login.js?v=workout-9fca2ecadd46",
  "/workout/troom-date-picker.css?v=workout-9fca2ecadd46",
  "/workout/troom-date-picker.js?v=workout-9fca2ecadd46",
  "/workout/workout.css?v=workout-9fca2ecadd46",
  "/workout/workout.js?v=workout-9fca2ecadd46"
];
// Only exact build URLs for public code/styles/icons may bypass the network.
const CACHEABLE_ASSETS = STATIC_ASSETS.filter(value => {
  const url = new URL(value, self.location.origin);
  return url.pathname.startsWith("/workout/") && /\.(?:js|css|png)$/.test(url.pathname)
    && (url.searchParams.get("v") === APP_BUILD_ID || url.pathname.startsWith("/workout/icons/"));
});
const STATIC_URLS = new Set(CACHEABLE_ASSETS.map(value => new URL(value, self.location.origin).href));
const LOGIN_ASSETS = CACHEABLE_ASSETS.filter(value => /\/(?:tlain-login|passkey-client)\.(?:js|css)\?/.test(value));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then(async cache => {
    await Promise.all(LOGIN_ASSETS.map(async value => {
      const response = await fetch(value);
      if (canCache(response)) await cache.put(value, response);
      else await response.body?.cancel();
    }));
  }));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([
    caches.keys().then((keys) => Promise.all(keys
      .filter((key) => key.startsWith("t-room-workout-") && key !== CACHE_NAME)
      .map((key) => caches.delete(key)))),
    self.clients.claim()
  ]));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !STATIC_URLS.has(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (canCache(response)) {
        event.waitUntil(cache.put(request, response.clone()));
      }
      return response;
    } catch {
      return new Response("Offline", { status: 503 });
    }
  })());
});

function canCache(response) {
  return response.ok && !response.redirected
    && !/\b(?:no-store|private)\b/i.test(response.headers.get("Cache-Control") || "");
}
