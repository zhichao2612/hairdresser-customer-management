const CACHE_NAME = "customer-workbench-v3";
const BASE_PATH = new URL(".", self.registration.scope).pathname;
const APP_SHELL = ["", "index.html", "manifest.webmanifest", "app-icon.svg", "app-icon-192.png", "app-icon-512.png", "favicon.svg"]
  .map((path) => `${BASE_PATH}${path}`);

function cacheSuccessfulResponse(event, request, responsePromise) {
  event.waitUntil(responsePromise.then((response) => {
    if (!response || !response.ok) return;
    try {
      const copy = response.clone();
      return caches.open(CACHE_NAME)
        .then((cache) => cache.put(request, copy))
        .catch((error) => console.error("Service worker cache update failed", error));
    } catch (error) {
      console.error("Service worker cache update failed", error);
    }
  }, () => {}));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL);
    const response = await fetch(`${BASE_PATH}index.html`);
    const html = await response.text();
    const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css)(?:\?[^"]*)?)"/g)]
      .map((match) => match[1]);
    await cache.addAll(assets);
  })());
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    const responsePromise = fetch(request);
    cacheSuccessfulResponse(event, `${BASE_PATH}index.html`, responsePromise);
    event.respondWith(responsePromise.catch(async () => (await caches.match(`${BASE_PATH}index.html`)) || Response.error()));
    return;
  }

  if (!(/\.(?:js|css|svg|png|woff2)$/.test(url.pathname) || url.pathname === `${BASE_PATH}manifest.webmanifest`)) return;

  const cachedPromise = caches.match(request);
  const networkPromise = cachedPromise.then((cached) => cached ? null : fetch(request));
  cacheSuccessfulResponse(event, request, networkPromise);
  event.respondWith(cachedPromise.then((cached) => cached || networkPromise));
});
