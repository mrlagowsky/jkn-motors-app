"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { STALE_BUILD_EVENT } from "@/lib/action-errors";
import { hasDirtyForm, markFormDirty } from "@/lib/dirty-forms";

/** Focus and "back to the app" checks at most this often… */
const CHECK_THROTTLE_MS = 60_000;
/** …and a check every 10 minutes while the app stays visible. */
const CHECK_EVERY_MS = 10 * 60_000;
/** One automatic reload per new build: if the page still is old after it, the banner shows instead. */
const RELOAD_KEY = "jkn:build-reload";

/**
 * Notices that the server now runs a newer build than this page (after an
 * update, a phone's tab or installed app can stay open for days). It asks
 * /api/health/build when the app comes back to the front, on focus and every
 * 10 minutes, and listens to the service worker's {type:"jkn:new-build"}.
 * Then it reloads the page by itself when nothing typed would be lost, and
 * otherwise shows a "Jest nowa wersja — Odśwież" bar at the top (the page
 * moves down under it, nothing is covered). A server action
 * that hit the stale build (useServerForm) shows the bar at once.
 */
export function BuildWatcher({ build }: { build: string }) {
  const t = useTranslations("appUpdate");
  const [stale, setStale] = useState(false);
  const lastCheck = useRef(0);
  // A full page load already under way (it brings the new build): a reload now would cancel it.
  const leavingAt = useRef(0);

  const onNewBuild = useCallback(
    (next: string | null) => {
      if (next && next === build) return;
      if (Date.now() - leavingAt.current < 5_000) return;
      if (!hasDirtyForm() && reloadAllowed(next ?? "?")) {
        window.location.reload();
        return;
      }
      setStale(true);
    },
    [build],
  );

  const check = useCallback(
    async (force = false) => {
      if (!build || document.visibilityState !== "visible") return;
      if (!force && Date.now() - lastCheck.current < CHECK_THROTTLE_MS) return;
      lastCheck.current = Date.now();
      try {
        const res = await fetch("/api/health/build", { cache: "no-store", credentials: "same-origin" });
        // Restarting or being updated (503): ask again next time.
        if (!res.ok) {
          lastCheck.current = 0;
          return;
        }
        const body = (await res.json()) as { build?: unknown };
        if (typeof body.build === "string" && body.build && body.build !== build) onNewBuild(body.build);
      } catch {
        lastCheck.current = 0;
      }
    },
    [build, onNewBuild],
  );

  useEffect(() => {
    const onVisible = () => void check();
    const onStale = () => setStale(true);
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: unknown; build?: unknown } | null;
      if (data && data.type === "jkn:new-build") onNewBuild(typeof data.build === "string" ? data.build : null);
    };
    // Anything typed into any form (not only ServerForm) counts as unsaved.
    const onInput = (e: Event) => {
      const target = e.target as Element | null;
      if (target && "closest" in target) markFormDirty(target.closest("form"));
    };
    const onLeave = () => {
      leavingAt.current = Date.now();
    };
    window.addEventListener("beforeunload", onLeave);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener(STALE_BUILD_EVENT, onStale);
    document.addEventListener("input", onInput, true);
    navigator.serviceWorker?.addEventListener("message", onMessage);
    const timer = window.setInterval(() => void check(true), CHECK_EVERY_MS);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener(STALE_BUILD_EVENT, onStale);
      document.removeEventListener("input", onInput, true);
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      window.clearInterval(timer);
    };
  }, [check, onNewBuild]);

  if (!stale) return null;
  return <StaleBanner label={t("banner")} reload={t("reload")} />;
}

/**
 * Set on <html> while the banner shows: its height. The page moves down by it
 * (body padding) and sticky bars at the top stick below it (the "Wybrano"
 * bar in batch-editor.tsx: top-[var(--top-bar-h,0px)]).
 */
const TOP_BAR_VAR = "--top-bar-h";

function StaleBanner({ label, reload }: { label: string; reload: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const body = document.body;
    const previousPadding = body.style.paddingTop;
    const measure = () => root.style.setProperty(TOP_BAR_VAR, `${Math.round(el.getBoundingClientRect().height)}px`);
    measure();
    body.style.paddingTop = `var(${TOP_BAR_VAR}, 0px)`;
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(el);
    return () => {
      resize?.disconnect();
      body.style.paddingTop = previousPadding;
      root.style.removeProperty(TOP_BAR_VAR);
    };
  }, []);

  return (
    <div
      ref={ref}
      role="status"
      data-testid="build-banner"
      className="fixed inset-x-0 top-0 z-50 border-b border-line bg-bg2/95 pt-[env(safe-area-inset-top)] backdrop-blur"
    >
      <div className="mx-auto flex min-h-touch max-w-3xl items-center justify-between gap-3 px-4 py-2">
        <p className="min-w-0 text-[15px] font-semibold">{label}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex min-h-touch shrink-0 items-center justify-center rounded-full bg-red px-5 font-bold text-on-red transition-colors hover:bg-red2 focus-visible:outline-2"
        >
          {reload}
        </button>
      </div>
    </div>
  );
}

/** At most one automatic reload per new build in this tab (sessionStorage may be blocked: then never). */
function reloadAllowed(next: string): boolean {
  try {
    if (window.sessionStorage.getItem(RELOAD_KEY) === next) return false;
    window.sessionStorage.setItem(RELOAD_KEY, next);
    return true;
  } catch {
    return false;
  }
}
