"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { SpeedLines } from "@/components/brand/speed-lines";
import { SubmitButton } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { SearchIcon } from "@/components/ui/icons";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { onActionError } from "@/lib/action-errors";
import { formatPhone } from "@/lib/identity";
import type { SearchResult } from "@/server/search/service";
import { attachVehicleAction } from "@/app/(staff)/pojazdy/[id]/wlasciciel/actions";
import { searchAction } from "@/app/(staff)/szukaj/actions";

/**
 * "Przypisz do klienta" (admin): find the customer as you type, then one 48 px
 * "Przypisz" per row, with a confirm naming the customer. One form: the
 * pressed row's button carries the customer id, the reason field is shared.
 */
export function OwnerPicker({ vehicleId, currentOwnerId }: { vehicleId: string; currentOwnerId: string | null }) {
  const t = useTranslations("vehicleOwner");
  const tl = useTranslations("labels");
  const { state, formProps } = useServerForm(attachVehicleAction, { resetOnSuccess: false });
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searching, start] = useTransition();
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
        const r = await searchAction(value).catch(onActionError);
        if (r && mine === seq.current) setResults(r);
      });
    }, 220);
    return () => window.clearTimeout(id);
  }, [q]);

  return (
    <ServerForm
      form={formProps}
      className="space-y-5"
      // Enter in a text field must never assign the first customer in the list.
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
      }}
      onSubmit={(e) => {
        const button = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const name = button?.dataset.name;
        if (!name || !window.confirm(t("assignConfirm", { name }))) e.preventDefault();
      }}
    >
      <input type="hidden" name="vehicleId" value={vehicleId} />
      <div>
        <label htmlFor="owner-search" className="label mb-2 block text-muted">
          {t("searchLabel")}
        </label>
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
          <input
            id="owner-search"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("searchPlaceholder")}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            aria-describedby="owner-search-hint"
            className="block min-h-14 w-full rounded-full border border-line bg-bg2 pr-12 pl-12 text-[17px] placeholder:text-muted focus:border-muted focus:outline-none"
          />
          {searching && <SpeedLines animated className="absolute top-1/2 right-4 -translate-y-1/2" />}
        </div>
        <p id="owner-search-hint" className="mt-2 text-[15px] text-muted">
          {t("searchHint")}
        </p>
      </div>
      <Field id="owner-reason" name="reason" label={t("reason")} autoComplete="off" maxLength={500} />
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <div aria-live="polite">
        {results !== null &&
          (results.length === 0 ? (
            <p className="py-4 text-muted">{t("noResults")}</p>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {results.map((r) => {
                const name = `${r.firstName} ${r.lastName}`.trim();
                return (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-3">
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className="font-bold break-words">{name}</span>
                        {r.vip && <span className="rounded border border-red px-1.5 text-[12px] font-bold text-red2">{tl("vip")}</span>}
                      </span>
                      <span className="block text-[15px] break-words text-muted">
                        {[r.companyName, r.phone ? formatPhone(r.phone) : null, ...r.vehicles.map((v) => `${v.make} ${v.model}`)].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    {r.id === currentOwnerId ? (
                      <span className="shrink-0 text-[15px] font-semibold text-muted">{t("isCurrent")}</span>
                    ) : (
                      <SubmitButton name="customerId" value={r.id} data-name={name} variant="secondary" block={false} className="shrink-0 px-5">
                        {t("assign")}
                      </SubmitButton>
                    )}
                  </li>
                );
              })}
            </ul>
          ))}
      </div>
    </ServerForm>
  );
}
