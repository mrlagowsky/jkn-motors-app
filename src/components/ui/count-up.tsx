"use client";

import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { formatInt } from "@/lib/format";

const noop = () => () => {};

/**
 * A key number that counts up (brand motion: "animacje liczb"). The server
 * renders the final value; the count runs only when the number appears on
 * an already running page (a navigation) or changes — never over the first
 * paint of a full load, so nothing flickers. Off with prefers-reduced-motion.
 */
export function CountUp({ value, durationMs = 700 }: { value: number; durationMs?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  // false while hydrating server HTML, true when rendered on the client.
  const onClient = useSyncExternalStore(noop, () => true, () => false);
  const from = useRef<number | null>(onClient ? 0 : null);

  useLayoutEffect(() => {
    const el = ref.current;
    const start = from.current;
    // A hidden page gets no animation frames: show the number as it is.
    if (!el || start === null || start === value || document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      from.current = value;
      return;
    }
    let frame = 0;
    const t0 = performance.now();
    const finish = () => {
      el.textContent = formatInt(value);
      from.current = value;
    };
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / durationMs);
      const eased = 1 - Math.pow(2, -10 * p); // expo-out
      el.textContent = formatInt(Math.round(start + (value - start) * (p === 1 ? 1 : eased)));
      // The baseline moves only once the count is done (an interrupted count restarts from it).
      if (p < 1) frame = requestAnimationFrame(tick);
      else from.current = value;
    };
    el.textContent = formatInt(start);
    frame = requestAnimationFrame(tick);
    // Frames stop when the tab goes to the background: never leave a half-counted number.
    const fallback = window.setTimeout(finish, durationMs + 150);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
      el.textContent = formatInt(value);
    };
  }, [value, durationMs]);

  return (
    <span ref={ref} className="tabular-nums">
      {formatInt(value)}
    </span>
  );
}
