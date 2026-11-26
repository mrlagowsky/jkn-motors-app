/*
 * JKN Motors service worker.
 * Phase 0: offline fallback page and static brand assets.
 * Phase 1 adds web push, recently opened records for offline reading and the
 * photo/video upload queue (spec §10, §13).
 */
// Bumping it drops every cache once; the static cache also renews itself per build (checkBuild).
// jkn-v6 (1.1.0): drops pages cached before the workshop view, which could hold customers' surnames.
const VERSION = "jkn-v6";
// Registered as /sw.js?dev=1 by `next dev`, whose chunk URLs are not
// content-hashed: caching them would serve stale code after every edit.
const DEV = new URL(self.location.href).searchParams.has("dev");
const STATIC_CACHE = `${VERSION}-static`;
const PAGES_CACHE = `${VERSION}-pages`;
const MAX_PAGES = 40;
const OFFLINE_URL = "/offline.html";
// "We're updating" (bilingual): the server is restarting or being updated, or
// the computer behind it is off. The front proxy of `npm run serve` answers
// it at this address at any time, so it is cached here for when nothing answers.
const MAINTENANCE_URL = "/maintenance.html";
// Set on the maintenance answers of the front proxy and of the Cloudflare Worker (deploy/cloudflare).
const MAINTENANCE_HEADER = "X-JKN-Maintenance";
const PRECACHE = [
  OFFLINE_URL,
  MAINTENANCE_URL,
  "/brand/logo/jkn-logo-bez-hasla-biale.svg",
  "/brand/logo/jkn-logo-pelne-biale.svg",
  "/icons/icon-192.png",
];
// The server can't answer (502/503/504), or Cloudflare can't reach it (520–530: the computer is off or rebooting).
const unavailable = (status) => status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530);

// Build chunks are content-hashed, so each upgrade would add its own to the
// static cache forever, and cached brand files would never change. The server
// names its build (/api/health/build); when that changes, everything but the
// precached files is dropped and those are fetched again.
const META_CACHE = `${VERSION}-meta`;
const BUILD_URL = "/api/health/build";
const BUILD_CHECK_MS = 10 * 60 * 1000;
let lastBuildCheck = 0;

async function checkBuild() {
  if (DEV || Date.now() - lastBuildCheck < BUILD_CHECK_MS) return;
  lastBuildCheck = Date.now();
  try {
    const response = await fetch(BUILD_URL, { cache: "no-store" });
    if (!response.ok) {
      // Restarting or being updated: the next navigation asks again.
      lastBuildCheck = 0;
      return;
    }
    const { build } = await response.json();
    if (!build) return;
    const meta = await caches.open(META_CACHE);
    const known = await meta.match(BUILD_URL);
    const knownBuild = known ? (await known.json()).build : null;
    if (knownBuild === build) return;
    if (knownBuild) {
      const cache = await caches.open(STATIC_CACHE);
      const keep = new Set(PRECACHE.map((p) => new URL(p, self.location.origin).href));
      for (const old of await cache.keys()) if (!keep.has(old.url)) await cache.delete(old);
      // A new logo, offline or maintenance page; the old copies stay if this fails.
      await Promise.all(PRECACHE.map((p) => fetch(p, { cache: "no-store" }).then((r) => (r.ok ? cache.put(p, r) : undefined)).catch(() => undefined)));
    }
    await meta.put(BUILD_URL, new Response(JSON.stringify({ build }), { headers: { "Content-Type": "application/json" } }));
    // Pages still open from the previous build reload themselves, or offer to (components/pwa/build-watcher.tsx).
    if (knownBuild) await announceBuild(build);
  } catch {
    // Offline, or the server is restarting: the next navigation tries again.
    lastBuildCheck = 0;
  }
}

async function announceBuild(build) {
  if (!self.clients) return;
  try {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) client.postMessage({ type: "jkn:new-build", build });
  } catch {
    // No window to tell: the next page load is the new build anyway.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      .then(() => checkBuild()),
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
  if (request.mode === "navigate") event.waitUntil(checkBuild());

  // Pages: network first. Recently opened records (customers, cars, visits)
  // stay readable offline (spec §13). Without one: the maintenance page when
  // the server is down or unreachable while the phone is online, the offline
  // page when the phone itself has no network. The page cache is cleared at
  // sign-out, and whenever a sign-in page opens: a session that expired or was
  // revoked (a lost phone) ends up there, and its pages must not stay readable offline.
  if (request.mode === "navigate") {
    if (/^\/(logowanie|zespol\/logowanie|aktywacja)(\/|$)/.test(url.pathname)) event.waitUntil(caches.delete(PAGES_CACHE));
    const readable = /^\/(klienci|pojazdy|wizyty|garaz|warsztat|zadania)(\/|$)/.test(url.pathname);
    const cachedPage = async () => (readable && (await caches.match(request, { cacheName: PAGES_CACHE }))) || undefined;
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (unavailable(response.status)) {
            const page = await cachedPage();
            if (page) return page;
            // Already the maintenance page (the front proxy while restarting): show it as it came.
            if (response.headers.get(MAINTENANCE_HEADER)) return response;
            return (await caches.match(MAINTENANCE_URL)) || response;
          }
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
        .catch(
          async () =>
            (await cachedPage()) ||
            // Online but no answer: the server (or the computer) is restarting.
            (self.navigator.onLine && (await caches.match(MAINTENANCE_URL))) ||
            caches.match(OFFLINE_URL),
        ),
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
