/* Public assets only. Never cache API responses, navigation/RSC or authenticated data. */
const CACHE = "pc-public-v1";
const FALLBACK = "/offline.html";
const PUBLIC = [FALLBACK, "/icons/partnerconsole-192.png", "/icons/partnerconsole-512.png", "/fonts/vazirmatn/vazirmatn-arabic-400.woff2", "/fonts/vazirmatn/vazirmatn-latin-400.woff2"];
function isPublicAsset(url) {
  // Next's build-generated JS/CSS are immutable and contain no account response data.
  return /^\/_next\/static\//.test(url.pathname) || /^\/fonts\/vazirmatn\/[^/]+\.woff2$/.test(url.pathname) || PUBLIC.includes(url.pathname) || ["/manifest.webmanifest", "/manifest-admin.webmanifest"].includes(url.pathname);
}
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(PUBLIC)));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("pc-public-") && key !== CACHE).map(key => caches.delete(key)))));
  // No forced activation or reload while a user is confirming a financial action.
});
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request, { cache: "no-store" }).catch(async () => (await (await caches.open(CACHE)).match(FALLBACK)) || Response.error()));
    return;
  }
  if (!isPublicAsset(url) || request.headers.has("authorization") || request.headers.has("rsc")) return;
  event.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    // Same-origin public assets only; avoid caching redirects, errors and server-declared private data.
    const control = response.headers.get("Cache-Control") || "";
    const type = response.headers.get("Content-Type") || "";
    if (response.ok && !response.redirected && response.type === "basic" && !/(private|no-store)/i.test(control) && (!type.includes("text/html") || url.pathname === FALLBACK)) {
      await cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  }));
});
