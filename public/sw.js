/*
 * JKN Motors service worker.
 * Phase 0: offline fallback page and static brand assets.
 * Phase 1 adds web push, recently opened records for offline reading and the
 * photo/video upload queue (spec §10, §13).
 */
const VERSION = "jkn-v3";
// Registered as /sw.js?dev=1 by `next dev`, whose chunk URLs are not
// content-hashed: caching them would serve stale code after every edit.
const DEV = new URL(self.location.href).searchParams.has("dev");
const STATIC_CACHE = `${VERSION}-static`;
const PAGES_CACHE = `${VERSION}-pages`;
const MAX_PAGES = 40;
const OFFLINE_URL = "/offline.html";
const PRECACHE = [
  OFFLINE_URL,
  "/brand/logo/jkn-logo-bez-hasla-biale.svg",
  "/brand/logo/jkn-logo-pelne-biale.svg",
  "/icons/icon-192.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Sign-out clears every cached personal page on this device.
self.addEventListener("message", (event) => {
  if (event.data === "clear-pages") event.waitUntil(caches.delete(PAGES_CACHE));
});

// Web push (spec §6): show the notification; tapping opens the exact screen.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "JKN Motors", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "JKN Motors", {
      body: data.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/favicon-32.png",
      data: { url: data.url || "/" },
      lang: "pl",
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin);
  // Only ever open our own pages.
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) {
          client.navigate(target.href);
          return client.focus();
        }
      }
      return self.clients.openWindow(target.href);
    }),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Pages: network first. Recently opened records (customers, cars, visits)
  // stay readable offline (spec §13); everything else falls back to the
  // offline page. The page cache is cleared at sign-out.
  if (request.mode === "navigate") {
    const readable = /^\/(klienci|pojazdy|wizyty|garaz|warsztat)(\/|$)/.test(url.pathname);
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (readable && response.ok && response.type === "basic") {
            const copy = response.clone();
            caches.open(PAGES_CACHE).then(async (cache) => {
              await cache.put(request, copy);
              const keys = await cache.keys();
              for (const old of keys.slice(0, Math.max(0, keys.length - MAX_PAGES))) await cache.delete(old);
            });
          }
          return response;
        })
        .catch(async () => (readable && (await caches.match(request, { cacheName: PAGES_CACHE }))) || caches.match(OFFLINE_URL)),
    );
    return;
  }

  // Immutable build assets and brand files: cache first (production only).
  if (DEV) return;
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/brand/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});
