"use client";

import { useEffect } from "react";

/** Registers the service worker (offline fallback now; push and upload queue in phase 1). */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    // In development the worker skips its static cache (see public/sw.js).
    const script = process.env.NODE_ENV === "production" ? "/sw.js" : "/sw.js?dev=1";
    navigator.serviceWorker.register(script, { scope: "/", updateViaCache: "none" }).catch((err) => {
      console.warn("Service worker registration failed", err);
    });
  }, []);
  return null;
}
