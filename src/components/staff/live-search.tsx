"use client";

import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { SpeedLines } from "@/components/brand/speed-lines";
import { SearchIcon } from "@/components/ui/icons";
import { formatPhone } from "@/lib/identity";
import type { SearchResult } from "@/server/search/service";
import { searchAction } from "@/app/(staff)/szukaj/actions";

/** One search field; searches as you type (spec §3). */
export function LiveSearch({ autoFocus = false, renderEmpty }: { autoFocus?: boolean; renderEmpty?: ReactNode }) {
  const t = useTranslations("search");
  const tl = useTranslations("labels");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [pending, start] = useTransition();
  const seq = useRef(0);

  useEffect(() => {
    const value = q.trim();
    if (value.length < 2) {
      const id = window.setTimeout(() => setResults(null), 0);
      return () => window.clearTimeout(id);
    }
    const mine = ++seq.current;
    const id = window.setTimeout(() => {
      start(async () => {
        const r = await searchAction(value);
        if (mine === seq.current) setResults(r);
      });
    }, 220);
    return () => window.clearTimeout(id);
  }, [q]);

  return (
    <div>
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          // Never submit a surrounding form (e.g. the new-customer flow).
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
          aria-label={t("label")}
          placeholder={t("placeholder")}
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          className="block min-h-14 w-full rounded-full border border-line bg-bg2 pr-12 pl-12 text-[17px] placeholder:text-muted focus:border-muted focus:outline-none"
        />
        {pending && <SpeedLines animated className="absolute top-1/2 right-4 -translate-y-1/2" />}
      </div>
      <div aria-live="polite" className="mt-3">
        {results === null ? (
          renderEmpty
        ) : results.length === 0 ? (
          <p className="py-4 text-muted">{t("noResults")}</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {results.map((r) => (
              <li key={r.id} className="py-3">
                <Link href={`/klienci/${r.id}` as Route} className="flex min-h-touch flex-wrap items-baseline gap-x-2 hover:text-red2">
                  <span className="font-bold">
                    {r.firstName} {r.lastName}
                  </span>
                  {r.vip && <span className="rounded border border-red px-1.5 text-[12px] font-bold text-red2">{tl("vip")}</span>}
                  {r.companyName && <span className="text-[15px] text-muted">{r.companyName}</span>}
                  {r.phone && <span className="text-[15px] text-muted">{formatPhone(r.phone)}</span>}
                </Link>
                {r.vehicles.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-2">
                    {r.vehicles.map((v) => (
                      <Link
                        key={v.id}
                        href={`/pojazdy/${v.id}` as Route}
                        className={`inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3 text-[14px] font-semibold ${
                          v.inWorkshop ? "border-red/70" : "border-line"
                        } ${v.status === "archived" ? "opacity-60" : ""}`}
                      >
                        {v.inWorkshop && <span aria-hidden="true" className="h-2 w-2 rounded-full bg-red" />}
                        {v.make} {v.model}
                        {v.plate ? ` · ${v.plate}` : ""}
                      </Link>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
