// بيجيب آخر نسخة من GitHub دايماً، والكاش احتياطي لو النت وقع.
const CACHE = "media-talky-4";
const FILES = ["./", "director/", "camera/", "remote/", "remote/manifest.webmanifest", "director/manifest.webmanifest", "camera/manifest.webmanifest", "style.css", "config.js", "app.js",
  "vendor/peerjs.min.js", "vendor/qrcode.js", "vendor/plex-arabic-400.woff2", "vendor/plex-arabic-500.woff2", "vendor/plex-arabic-700.woff2", "vendor/plex-latin-400.woff2", "vendor/plex-latin-500.woff2", "vendor/plex-latin-700.woff2",
  "icons/director-192.png", "icons/director-512.png", "icons/logo.png", "icons/remote-192.png", "icons/remote-512.png", "icons/camera-192.png", "icons/camera-512.png"];

self.addEventListener("install", e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
});
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("media-talky") && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(url.href, { cache: "no-cache" });
      if (res.ok) cache.put(url.href, res.clone());
      return res;
    } catch (err) {
      return (await cache.match(url.href, { ignoreSearch: true })) || Response.error();
    }
  })());
});
