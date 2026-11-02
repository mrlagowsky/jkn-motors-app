"use client";

import { useTranslations } from "next-intl";
import { useContext, useMemo, useState } from "react";
import { FieldError } from "@/components/ui/field";
import { FieldErrorsContext } from "@/components/ui/server-form";
import { needKey, requirementsFor, type BookingService, type ServiceRules } from "@/lib/booking";
import { formatDayLong, formatDayShort, formatHour } from "@/lib/format";

/** How many days the list shows before "Pokaż kolejne dni" (three working weeks). */
const FIRST_DAYS = 15;

type DayOffer = { flexible: boolean; hours: string[] };

/**
 * Online booking (US-C03, owner's changes 02.11.2026): what the car needs
 * (several services at once), the day, and the hour it comes — or "jeszcze
 * nie wiem, w godzinach otwarcia". What is free depends on the services (bay
 * type and length, never shown), so the days follow the choice. Posts
 * `services`, `day` and `time` ("" = no hour yet).
 */
export function SlotPicker({
  services,
  rules,
  offers,
  days,
  hours,
  openFrom,
  openTo,
  defaultServices = [],
  fixedNeed,
  current,
}: {
  /** Omitted when moving a booking: its services stay. */
  services?: { key: BookingService; label: string }[];
  rules: ServiceRules;
  offers: Record<string, Record<string, DayOffer>>;
  days: string[];
  hours: string[];
  openFrom: string;
  openTo: string;
  defaultServices?: string[];
  /** Moving a booking: the capacity need of its services. */
  fixedNeed?: string;
  /** The booking being moved, marked in the list. */
  current?: { day: string; time: string | null } | null;
}) {
  const t = useTranslations("customer.book");
  const errors = useContext(FieldErrorsContext);
  const [chosen, setChosen] = useState<string[]>(defaultServices);
  const [day, setDay] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const key = fixedNeed ?? needKey(requirementsFor(chosen, rules));
  const byDay = useMemo(() => offers[key] ?? {}, [offers, key]);
  // A day or hour that isn't free for the new choice of services is dropped.
  const offer = day ? byDay[day] : undefined;
  const pickedDay = offer ? day : null;
  const pickedTime =
    offer && time !== null && (time === "" ? offer.flexible : offer.hours.includes(time)) ? time : offer ? (offer.flexible ? "" : (offer.hours[0] ?? "")) : "";
  const shown = all ? days : days.slice(0, FIRST_DAYS);
  const toggle = (k: string, on: boolean) => setChosen((c) => (on ? [...new Set([...c, k])] : c.filter((x) => x !== k)));

  return (
    <>
      {services ? (
        <fieldset aria-describedby={errors.services ? "services-error" : undefined}>
          <legend className="label mb-1 text-muted">{t("services")}</legend>
          <p className="mb-2 text-[15px] text-muted">{t("servicesHint")}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {services.map((s) => {
              const on = chosen.includes(s.key);
              return (
                <label
                  key={s.key}
                  className={`flex min-h-touch cursor-pointer items-center gap-3 rounded-card border px-4 py-3 font-semibold transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-red ${
                    on ? "border-red bg-red/10" : "border-line hover:border-muted"
                  }`}
                >
                  <input type="checkbox" name="services" value={s.key} checked={on} onChange={(e) => toggle(s.key, e.target.checked)} className="h-5 w-5 shrink-0 accent-[var(--red)]" />
                  {s.label}
                </label>
              );
            })}
          </div>
          <FieldError id="services-error">{errors.services}</FieldError>
        </fieldset>
      ) : null}

      <fieldset aria-describedby={errors.day ? "day-error" : undefined}>
        <legend className="label mb-1 text-muted">{t("pickDay")}</legend>
        {Object.keys(byDay).length === 0 ? (
          <p className="rounded-card border border-line p-4">{t("noSlots")}</p>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {shown.map((d) => {
              const ok = !!byDay[d];
              const on = pickedDay === d;
              return (
                <label
                  key={d}
                  className={`flex min-h-touch flex-col items-center justify-center rounded-[10px] border px-1 py-2 text-center transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-red ${
                    !ok
                      ? "cursor-not-allowed border-line text-muted/60"
                      : on
                        ? "border-red bg-red text-on-red"
                        : "cursor-pointer border-line hover:border-muted"
                  } ${current?.day === d ? "outline-2 outline-offset-2 outline-dashed outline-muted" : ""}`}
                >
                  <input type="radio" name="day" value={d} disabled={!ok} checked={on} onChange={() => setDay(d)} className="sr-only" />
                  <span className="sr-only">{formatDayLong(d)}</span>
                  <span aria-hidden="true" className="text-[13px] leading-tight">{formatDayShort(d).split(" ")[0]}</span>
                  <span aria-hidden="true" className={`font-bold leading-tight ${ok ? "" : "line-through"}`}>{formatDayShort(d).split(" ")[1]}</span>
                  {!ok && <span className="text-[11px] leading-tight">{t("dayFull")}</span>}
                </label>
              );
            })}
          </div>
        )}
        {!all && days.length > FIRST_DAYS && (
          <button type="button" onClick={() => setAll(true)} className="mt-3 min-h-touch text-[15px] font-semibold underline underline-offset-4">
            {t("moreDays")}
          </button>
        )}
        <FieldError id="day-error">{errors.day}</FieldError>
      </fieldset>

      {offer && pickedDay && (
        <div>
          <label htmlFor="time" className="label mb-2 block text-muted">{t("pickTime", { day: formatDayLong(pickedDay) })}</label>
          <select
            id="time"
            name="time"
            value={pickedTime}
            onChange={(e) => setTime(e.target.value)}
            aria-invalid={errors.time ? true : undefined}
            aria-describedby={errors.time ? "time-error" : "time-hint"}
            className="block min-h-touch w-full rounded-[10px] border border-line bg-bg2 px-4 text-[17px] text-ink focus:border-muted focus:outline-none"
          >
            <option value="" disabled={!offer.flexible}>{t("timeFlexible", { from: formatHour(openFrom), to: formatHour(openTo) })}</option>
            {hours.map((h) => (
              <option key={h} value={h} disabled={!offer.hours.includes(h)}>{formatHour(h)}</option>
            ))}
          </select>
          <p id="time-hint" className="mt-2 text-[15px] text-muted">{pickedTime === "" ? t("timeFlexibleHint") : t("timeHint")}</p>
          <FieldError id="time-error">{errors.time}</FieldError>
        </div>
      )}
    </>
  );
}
