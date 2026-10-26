import Link from "next/link";
import type { Route } from "next";

/** Link-based tabs (server-rendered; each tab is its own URL so back/forward work). */
export function Tabs({ items, current }: { items: { key: string; label: string; href: string; count?: number }[]; current: string }) {
  return (
    <nav aria-label="Sekcje" className="-mx-4 mb-8 overflow-x-auto border-b border-line px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
      <ul className="flex min-w-max gap-1">
        {items.map((it) => {
          const active = it.key === current;
          return (
            <li key={it.key}>
              <Link
                href={it.href as Route}
                aria-current={active ? "page" : undefined}
                scroll={false}
                className={`relative flex min-h-touch items-center gap-1.5 px-3 font-semibold transition-colors ${active ? "text-ink" : "text-muted hover:text-ink"}`}
              >
                {it.label}
                {it.count ? <span className="rounded-full bg-bg3 px-1.5 text-[12px]">{it.count}</span> : null}
                {/* The underline draws in from the left when a tab becomes active. */}
                {active && <span aria-hidden="true" className="jkn-underline absolute inset-x-3 bottom-0 h-[3px] bg-red" />}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
