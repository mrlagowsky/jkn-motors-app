"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** Height of the staff bottom navigation above the phone's safe area: 64 px items + 1 px border (staff-nav.tsx). */
export const STAFF_NAV_PX = 65;

/**
 * Set on <html> while an action bar is on screen: the distance in px from the
 * bottom of the viewport to the bar's top edge ("0px" when none). The upload
 * tray floats above it, so it never covers the form's only submit button.
 */
export const ACTION_BAR_TOP_VAR = "--action-bar-top";

/**
 * The bar with a form's one submit button (live check-in, "Zapisz N pozycji"):
 * sticky right on top of the staff bottom navigation and the safe area.
 */
export function ActionBar({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      root.style.setProperty(ACTION_BAR_TOP_VAR, r.bottom > 0 && r.top < vh ? `${Math.round(vh - r.top)}px` : "0px");
    };
    // At the end of the page the bar rises above its stuck place: follow it.
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    resize?.observe(el);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resize?.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      root.style.removeProperty(ACTION_BAR_TOP_VAR);
    };
  }, []);

  return (
    <div
      ref={ref}
      style={{ bottom: `calc(${STAFF_NAV_PX}px + env(safe-area-inset-bottom))` }}
      className="sticky z-30 -mx-4 space-y-3 border-t border-line bg-bg/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-card sm:border"
    >
      {children}
    </div>
  );
}
