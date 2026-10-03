/*
 * ROSGrader service worker (S13). Makes the app installable and keeps the static build assets warm — nothing else.
 * It never caches pages (HTML), API or action responses, review/admin/submission routes, or anything that is not a
 * same-origin, successful, plain GET of a static asset. Network first: the cache only answers when offline.
 * Signing out clears it (a "clear" message from the login page, plus Clear-Site-Data on the signed-out page).
 */
const CACHE = "rosgrader-static-v1";
const STATIC_PREFIXES = ["/_next/static/", "/icons/"];

function isCacheable(request) {
  if (request.method !== "GET" || request.mode === "navigate") return false;
  if (request.headers.has("range") || request.headers.has("authorization")) return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (!STATIC_PREFIXES.some((p) => url.pathname.startsWith(p))) return false;
  // build assets are content-hashed; anything else with a query string is not a plain static file
  return url.search === "" || url.pathname.startsWith("/_next/static/");
}

function isStorable(response) {
  return response && response.status === 200 && response.type === "basic";
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (isStorable(response)) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const hit = await cache.match(request);
    if (hit) return hit;
    throw error;
  }
}

async function clearAll() {
  for (const key of await caches.keys()) await caches.delete(key);
}

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  if (isCacheable(event.request)) event.respondWith(networkFirst(event.request));
});

self.addEventListener("message", (event) => {
  if (event.data === "clear" && event.origin === self.location.origin) event.waitUntil(clearAll());
});

self.__rosgraderSw = { isCacheable, isStorable, CACHE };
