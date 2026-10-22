import type { ReactNode } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";

/** Screen title in the display style (900 italic, width 125, uppercase). */
export function ScreenHeader({
  title,
  eyebrow,
  lead,
  action,
}: {
  title: ReactNode;
  eyebrow?: ReactNode;
  lead?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="mb-6 space-y-3">
      {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <h1 className="display text-[clamp(2rem,9vw,3rem)]">{title}</h1>
        {action ? <div className="whitespace-nowrap">{action}</div> : null}
      </div>
      {lead ? <p className="max-w-prose text-muted">{lead}</p> : null}
    </header>
  );
}

export function Card({ children, className = "", as: As = "section" }: { children: ReactNode; className?: string; as?: "section" | "div" | "article" | "li" }) {
  return <As className={`rounded-card border border-line bg-bg2 p-5 ${className}`}>{children}</As>;
}

export function SectionTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="heading mb-3 text-xl">
      {children}
    </h2>
  );
}

type Tone = "info" | "success" | "warning" | "danger";
const toneClass: Record<Tone, string> = {
  info: "border-info/50 bg-info/10",
  success: "border-success/50 bg-success/10",
  warning: "border-warning/60 bg-warning/10",
  danger: "border-danger/60 bg-danger/10",
};

export function Notice({ tone = "info", children, role }: { tone?: Tone; children: ReactNode; role?: "alert" | "status" }) {
  return (
    <div role={role ?? (tone === "danger" ? "alert" : "status")} className={`rounded-card border px-4 py-3 ${toneClass[tone]}`}>
      {children}
    </div>
  );
}

export function EmptyState({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return (
    <div className="rounded-card border border-dashed border-line px-5 py-10 text-center">
      {title ? <p className="heading mb-2 text-lg">{title}</p> : null}
      <p className="mx-auto max-w-sm text-muted">{children}</p>
    </div>
  );
}

/** "do uzupełnienia" marker for [BRAK] values. */
export function Missing({ children }: { children: ReactNode }) {
  return <span className="rounded border border-warning/60 px-2 py-0.5 text-[13px] text-warning">{children}</span>;
}

export function Page({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
  return (
    <main id="main" className={`mx-auto w-full px-4 pt-6 pb-36 sm:px-6 ${narrow ? "max-w-md" : "max-w-3xl"}`}>
      {children}
    </main>
  );
}
