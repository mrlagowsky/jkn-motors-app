"use client";

import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { SpeedLines } from "@/components/brand/speed-lines";
import { buttonClass } from "@/components/ui/button-styles";
import { ChevronRightIcon, SearchIcon } from "@/components/ui/icons";
import { onActionError } from "@/lib/action-errors";
import type { VehicleSearchRow } from "@/server/search/service";
import { searchVehiclesAction, type OrderHit } from "@/app/(staff)/szukaj/actions";

/**
 * Car search for the workshop view and the check-in picker (owner feedback 26.11.2026):
 * plate, VIN tail, make or model — and an order number ("15/2026") opens that zlecenie.
 * Never shows customer data beyond the first name (the server masks it).
 * `checkIn`: each car gets its main action (Przyjmij / W warsztacie → / a reason it can't).
 * `book`: each car gets "Umów" instead (office, a customer on the phone — owner 22.12.2026).
 */
export function VehicleSearch({
  checkIn = false,
  book = false,
  autoFocus = false,
  renderEmpty,
}: {
  checkIn?: boolean;
  book?: boolean;
  autoFocus?: boolean;
  renderEmpty?: ReactNode;
}) {
  const t = useTranslations("workshopView.search");
  const [q, setQ] = useState("");
  const [result, setResult] = useState<{ order: OrderHit; vehicles: VehicleSearchRow[] } | null>(null);
  const [pending, start] = useTransition();
  const seq = useRef(0);

  useEffect(() => {
    const value = q.trim();
    if (value.length < 2) {
      const id = window.setTimeout(() => setResult(null), 0);
      return () => window.clearTimeout(id);
    }
    const mine = ++seq.current;
    const id = window.setTimeout(() => {
      start(async () => {
        // A failure on the way keeps the previous result instead of replacing the page.
        const r = await searchVehiclesAction(value).catch(onActionError);
        if (r && mine === seq.current) setResult(r);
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
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
          aria-label={t("label")}
          placeholder={t("placeholder")}
          autoFocus={autoFocus}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          enterKeyHint="search"
          className="block min-h-14 w-full rounded-full border border-line bg-bg2 pr-12 pl-12 text-[17px] placeholder:text-muted focus:border-muted focus:outline-none"
        />
        {pending && <SpeedLines animated className="absolute top-1/2 right-4 -translate-y-1/2" />}
      </div>
      <div aria-live="polite" className="mt-3">
        {result === null ? (
          renderEmpty
        ) : (
          <>
            {result.order && (
              <Link
                href={`/wizyty/${result.order.id}` as Route}
                className="mb-3 flex min-h-touch items-center justify-between gap-3 rounded-card border border-red/70 bg-red/10 px-4 py-3"
              >
                <span className="min-w-0">
                  <span className="block font-bold">{result.order.number ? t("order", { number: result.order.number }) : t("orderOpen")}</span>
                  <span className="block truncate text-[15px] text-muted">
                    {[`${result.order.make} ${result.order.model}`, result.order.plate].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <ChevronRightIcon className="shrink-0" />
              </Link>
            )}
            {result.vehicles.length === 0 ? (
              !result.order && <p className="py-4 text-muted">{t("noResults")}</p>
            ) : (
              <VehicleList rows={result.vehicles} checkIn={checkIn} book={book} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** One row per car: make and model, plate chip, owner's first name; in check-in or booking mode the main action. */
export function VehicleList({ rows, checkIn, book = false }: { rows: VehicleSearchRow[]; checkIn: boolean; book?: boolean }) {
  const t = useTranslations("workshopView.search");
  const tp = useTranslations("workshopView.checkInPicker");
  const tb = useTranslations("booking");
  return (
    <ul className="divide-y divide-line border-y border-line">
      {rows.map((v) => {
        const car = `${v.make} ${v.model}`;
        const owner = v.owner ? `${v.owner.firstName} ${v.owner.lastName}`.trim() : null;
        return (
          <li key={v.id} className="flex items-center gap-3 py-3">
            <Link href={`/pojazdy/${v.id}` as Route} className={`flex min-h-touch min-w-0 flex-1 flex-col justify-center hover:text-red2 ${v.status === "archived" ? "opacity-70" : ""}`}>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="truncate font-bold">{car}</span>
                {v.plate && <span className="rounded border border-line bg-bg3 px-1.5 font-mono text-[14px] font-semibold tracking-wide">{v.plate}</span>}
              </span>
              <span className="block truncate text-[15px] text-muted">
                {[v.modelYear, owner ? t("owner", { name: owner }) : tp("noOwner")].filter(Boolean).join(" · ")}
              </span>
            </Link>
            {book ? (
              // A car in the workshop now can still be booked for later.
              v.status === "archived" ? (
                <span className="label shrink-0 text-muted">{tp("archived")}</span>
              ) : !v.owner ? (
                <span className="label shrink-0 text-warning">{tp("noOwner")}</span>
              ) : (
                <Link href={`/pojazdy/${v.id}/rezerwacja` as Route} aria-label={tb("bookCar", { car })} className={`${buttonClass("primary")} shrink-0 px-5`}>
                  {tb("bookShort")}
                </Link>
              )
            ) : checkIn ? (
              v.activeVisit ? (
                <Link href={`/wizyty/${v.activeVisit.id}` as Route} className={`${buttonClass("secondary")} shrink-0 px-4`}>
                  {tp("inWorkshop")}
                </Link>
              ) : v.status === "archived" ? (
                <span className="label shrink-0 text-muted">{tp("archived")}</span>
              ) : !v.owner ? (
                <span className="label shrink-0 text-warning">{tp("noOwner")}</span>
              ) : (
                <Link href={`/pojazdy/${v.id}/nowa-wizyta` as Route} aria-label={tp("checkInCar", { car })} className={`${buttonClass("primary")} shrink-0 px-5`}>
                  {tp("checkIn")}
                </Link>
              )
            ) : v.activeVisit ? (
              <Link href={`/wizyty/${v.activeVisit.id}` as Route} className="label inline-flex min-h-touch shrink-0 items-center gap-1.5 text-ink">
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-red" />
                {tp("inWorkshop")}
              </Link>
            ) : (
              <ChevronRightIcon className="shrink-0 text-muted" />
            )}
          </li>
        );
      })}
    </ul>
  );
}
