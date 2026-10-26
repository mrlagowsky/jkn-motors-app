/**
 * Three red "speed lines" (26/18/10 px wide, 3 px high, right-aligned) — the
 * brand's signature mark: section eyebrows, separators and loading states.
 */
export function SpeedLines({ className = "", animated = false }: { className?: string; animated?: boolean }) {
  const anim = animated ? "animate-[jkn-speed_0.9s_ease-out_infinite]" : "";
  // Static lines slide in once (eyebrows); the loader keeps moving.
  return (
    <span aria-hidden="true" className={`inline-flex flex-col items-end gap-[3px] ${animated ? "" : "jkn-lines"} ${className}`}>
      <span className={`block h-[3px] w-[26px] bg-red ${anim}`} />
      <span className={`block h-[3px] w-[18px] bg-red ${anim} [animation-delay:90ms]`} />
      <span className={`block h-[3px] w-[10px] bg-red ${anim} [animation-delay:180ms]`} />
    </span>
  );
}

/** Section eyebrow: speed lines + spaced uppercase label. */
export function Eyebrow({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={`eyebrow flex items-center gap-3 ${className}`}>
      <SpeedLines />
      <span>{children}</span>
    </p>
  );
}

export function SpeedLinesLoader({ label }: { label: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-3 py-10 text-muted">
      <SpeedLines animated />
      <span className="sr-only">{label}</span>
    </div>
  );
}
