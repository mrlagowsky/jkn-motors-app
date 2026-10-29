"use client";

import { useTranslations } from "next-intl";
import { useContext, useMemo, useState } from "react";
import { FieldError } from "@/components/ui/field";
import { FieldErrorsContext } from "@/components/ui/server-form";
import { formatDayLong, formatDayShort } from "@/lib/format";

/** How many days the list shows before "Pokaż kolejne dni". */
const FIRST_DAYS = 10;

/**
 * Online booking (US-C03): the service category, then a free drop-off —
 * morning or afternoon of an open day. What is free depends on the category
 * (its bay type and length), so the list follows the chosen one. Posts
 * `categoryId` and `slot` ("YYYY-MM-DD:0" morning, ":1" afternoon).
 */
export function SlotPicker({
  categories,
  defaultCategory,
  days,
  times,
  free,
  halfDays,
  current,
}: {
  /** Omitted: the category is fixed (moving a booking). */
  categories?: { id: string; name: string }[];
  defaultCategory: string;
  days: string[];
  times: { morning: string; afternoon: string };
  free: Record<string, string[]>;
  halfDays: Record<string, number>;
  /** The booking being moved, marked in the list. */
  current?: string | null;
}) {
  const t = useTranslations("customer.book");
  const errors = useContext(FieldErrorsContext);
  const [category, setCategory] = useState(defaultCategory);
  const [slot, setSlot] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const freeSet = useMemo(() => new Set(free[category] ?? []), [free, category]);
  // A choice that isn't free for another category is dropped.
  const chosen = slot && freeSet.has(slot) ? slot : null;
  const shown = all ? days : days.slice(0, FIRST_DAYS);
  const length = (n: number) => (n === 1 ? t("lengthHalf") : n % 2 === 0 ? t("lengthDays", { n: n / 2 }) : t("lengthDaysAndHalf", { n: (n - 1) / 2 }));

  return (
    <>
      {categories ? (
        <fieldset>
          <legend className="label mb-2 text-muted">{t("category")}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {categories.map((c) => (
              <label
                key={c.id}
                className={`flex min-h-touch cursor-pointer items-center gap-3 rounded-card border px-4 py-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-red ${
                  category === c.id ? "border-red bg-red/10" : "border-line hover:border-muted"
                }`}
              >
                <input type="radio" name="categoryId" value={c.id} checked={category === c.id} onChange={() => setCategory(c.id)} className="h-5 w-5 shrink-0 accent-[var(--red)]" />
                <span>
                  <span className="block font-semibold">{c.name}</span>
                  <span className="block text-[13px] text-muted">{t("lengthLine", { length: length(halfDays[c.id] ?? 2) })}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <input type="hidden" name="categoryId" value={category} />
      )}

      <fieldset aria-describedby={errors.slot ? "slot-error" : undefined}>
        <legend className="label mb-1 text-muted">{t("pickSlot")}</legend>
        <p className="mb-3 text-[15px] text-muted">{t("pickSlotHint", { morning: times.morning, afternoon: times.afternoon })}</p>
        {freeSet.size === 0 ? (
          <p className="rounded-card border border-line p-4">{t("noSlots")}</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {shown.map((day) => {
              const parts = [
                { key: `${day}:0`, time: times.morning, part: "morning" as const },
                { key: `${day}:1`, time: times.afternoon, part: "afternoon" as const },
              ];
              const anyFree = parts.some((p) => freeSet.has(p.key));
              return (
                <li key={day} className="flex items-center justify-between gap-3 py-2">
                  <span className={`font-semibold ${anyFree ? "" : "text-muted"}`}>
                    {formatDayShort(day)}
                    {!anyFree && <span className="block text-[13px] font-normal">{t("dayFull")}</span>}
                  </span>
                  <span className="flex gap-2">
                    {parts.map((p) => {
                      const ok = freeSet.has(p.key);
                      const on = chosen === p.key;
                      return (
                        <label
                          key={p.key}
                          className={`inline-flex min-h-touch min-w-[5.5rem] items-center justify-center rounded-full border px-3 text-[15px] font-semibold transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-red ${
                            !ok
                              ? "cursor-not-allowed border-line text-muted/60 line-through"
                              : on
                                ? "border-red bg-red text-on-red"
                                : "cursor-pointer border-line hover:border-muted"
                          } ${current === p.key ? "outline-2 outline-offset-2 outline-dashed outline-muted" : ""}`}
                        >
                          <input type="radio" name="slot" value={p.key} disabled={!ok} checked={on} onChange={() => setSlot(p.key)} className="sr-only" />
                          <span className="sr-only">{formatDayLong(day)}, {t(p.part).toLowerCase()}, </span>
                          {p.time}
                        </label>
                      );
                    })}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {!all && days.length > FIRST_DAYS && (
          <button type="button" onClick={() => setAll(true)} className="mt-3 min-h-touch text-[15px] font-semibold underline underline-offset-4">
            {t("moreDays")}
          </button>
        )}
        <FieldError id="slot-error">{errors.slot}</FieldError>
      </fieldset>
    </>
  );
}
