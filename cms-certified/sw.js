// sw.js — the service worker: a small script the browser keeps running in the background
// for this app. It saves a copy of every app file on first visit and answers from that
// copy when there's no connection, which is what makes the app work on a plane.
// Bump VERSION whenever app files change, so devices fetch the new copy.
const VERSION = "cmsc-1.0.0";
const FILES = [
  "./", "index.html", "app.js", "sync.js", "firebase-config.js", "vendor/firebase.js",
  "data/cards.json", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("cmsc-") && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("message", (e) => { if (e.data === "skip") self.skipWaiting(); });

// Same-site files: answer from the saved copy at once, refresh it in the background.
// Everything else (Firebase sign-in and database traffic) goes straight to the network;
// Firebase handles its own offline queue.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then((r) => { if (r.ok) cache.put(e.request, r.clone()); return r; }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    return (await net) || (e.request.mode === "navigate" ? cache.match("index.html") : Response.error());
  }));
});
