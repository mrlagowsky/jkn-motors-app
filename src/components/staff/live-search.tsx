"use client";

import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { SpeedLines } from "@/components/brand/speed-lines";
import { ChevronRightIcon, SearchIcon } from "@/components/ui/icons";
import { onActionError } from "@/lib/action-errors";
import { formatPhone } from "@/lib/identity";
import type { SearchResult, VehicleSearchRow } from "@/server/search/service";
import { ownerlessSearchAction } from "@/app/(staff)/pojazdy/[id]/wlasciciel/actions";
import { findOrderAction, searchAction, type OrderHit } from "@/app/(staff)/szukaj/actions";

/** The zlecenie whose number was typed, above the customer results. */
function OrderHitLink({ order }: { order: NonNullable<OrderHit> }) {
  const t = useTranslations("workshopView.search");
  return (
    <Link href={`/wizyty/${order.id}` as Route} className="mb-3 flex min-h-touch items-center justify-between gap-3 rounded-card border border-red/70 bg-red/10 px-4 py-3">
      <span className="min-w-0">
        <span className="block font-bold">{order.number ? t("order", { number: order.number }) : t("orderOpen")}</span>
        <span className="block truncate text-[15px] text-muted">{[`${order.make} ${order.model}`, order.plate].filter(Boolean).join(" · ")}</span>
      </span>
      <ChevronRightIcon className="shrink-0" />
    </Link>
  );
}

/** One search field; searches as you type (spec §3). */
export function LiveSearch({ autoFocus = false, renderEmpty }: { autoFocus?: boolean; renderEmpty?: ReactNode }) {
  const t = useTranslations("search");
  const tl = useTranslations("labels");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [ownerless, setOwnerless] = useState<VehicleSearchRow[]>([]);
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
        // A failure on the way keeps the previous results instead of replacing the page.
        const [r, o] = await Promise.all([searchAction(value).catch(onActionError), ownerlessSearchAction(value).catch(() => [])]);
        if (r && mine === seq.current) {
          setResults(r);
          setOwnerless(o);
        }
      });
    }, 220);
    return () => window.clearTimeout(id);
  }, [q]);

  // "15/2026" (or an old JKN number) opens that zlecenie (owner feedback 26.11.2026).
  const [order, setOrder] = useState<OrderHit>(null);
  const orderSeq = useRef(0);
  useEffect(() => {
    const value = q.trim();
    const mine = ++orderSeq.current;
    if (!/\d/.test(value)) {
      const id = window.setTimeout(() => setOrder(null), 0);
      return () => window.clearTimeout(id);
    }
    const id = window.setTimeout(() => {
      findOrderAction(value)
        .catch(() => null)
        .then((o) => mine === orderSeq.current && setOrder(o));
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
        {order && results !== null && <OrderHitLink order={order} />}
        {results === null ? (
          renderEmpty
        ) : results.length === 0 && ownerless.length === 0 ? (
          order ? null : <p className="py-4 text-muted">{t("noResults")}</p>
        ) : (
          <>
          {results.length > 0 && <ul className="divide-y divide-line border-y border-line">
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
          </ul>}
          {/* Cars without an owner aren't anyone's: they show on their own. */}
          <OwnerlessCars cars={ownerless} />
          </>
        )}
      </div>
    </div>
  );
}

/** "Auta bez właściciela" (owner feedback 26.11.2026): detached cars, found by plate, VIN, make or model. */
function OwnerlessCars({ cars }: { cars: VehicleSearchRow[] }) {
  const t = useTranslations("vehicleOwner");
  const tv = useTranslations("vehiclePage");
  if (cars.length === 0) return null;
  return (
    <section className="mt-5 first:mt-0">
      <h2 className="label mb-1 text-muted">{t("ownerlessTitle")}</h2>
      <ul className="divide-y divide-line border-y border-line">
        {cars.map((v) => (
          <li key={v.id}>
            <Link href={`/pojazdy/${v.id}` as Route} className={`flex min-h-touch flex-wrap items-baseline gap-x-2 py-3 hover:text-red2 ${v.status === "archived" ? "opacity-60" : ""}`}>
              <span className="font-bold">
                {v.make} {v.model}
                {v.modelYear ? ` (${v.modelYear})` : ""}
              </span>
              {v.plate && <span className="text-[15px] text-muted">{v.plate}</span>}
              <span className="text-[15px] font-semibold text-warning">{tv("noOwner")}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
