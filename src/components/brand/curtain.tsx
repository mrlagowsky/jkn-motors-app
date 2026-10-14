"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

const COOKIE = "jkn_curtain";

/**
 * The red-and-black curtain (~0.9 s) plays once, between sign-in and the first
 * screen, so it never slows staff work (spec §13). Skipped entirely with
 * prefers-reduced-motion. Never blocks input: pointer-events are off.
 */
export function Curtain() {
  const [play, setPlay] = useState(false);
  // The root layout stays mounted across the post-sign-in redirect (a soft
  // navigation), so re-check the flag whenever the route changes.
  const pathname = usePathname();

  useEffect(() => {
    if (!document.cookie.split("; ").some((c) => c === `${COOKIE}=1`)) return;
    document.cookie = `${COOKIE}=; Max-Age=0; path=/`;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Defer so the state update isn't synchronous inside the effect body.
    const start = window.setTimeout(() => setPlay(true), 0);
    const stop = window.setTimeout(() => setPlay(false), 1000);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(stop);
    };
  }, [pathname]);

  if (!play) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[100] overflow-hidden">
      <div className="absolute inset-y-0 -left-1/4 w-[150%] animate-[jkn-curtain_0.9s_cubic-bezier(0.16,1,0.3,1)_forwards] bg-brand-black">
        <div className="absolute inset-y-0 right-0 w-24 bg-red" />
      </div>
    </div>
  );
}
