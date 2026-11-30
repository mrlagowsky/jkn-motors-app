"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { formatKm } from "@/lib/format";
import { matchesSearch } from "./batch-logic";
import type { CatalogAction } from "./item-logic";

/** "co 12 miesięcy / 15 000 km · dla tego auta" for a catalogue action; "" without an interval. */
export function useIntervalText() {
  const tm = useTranslations("admin.catalog");
  const t = useTranslations("itemsBatch");
  return (a: CatalogAction | null | undefined) => {
    if (!a || a.seasonStart) return "";
    const parts = [a.intervalMonths ? tm("months", { n: a.intervalMonths }) : null, a.intervalKm ? formatKm(a.intervalKm) : null].filter(Boolean);
    if (parts.length === 0) return "";
    return `${parts.join(" / ")}${a.intervalSource === "vehicle" ? ` · ${t("forCar")}` : ""}`;
  };
}

/**
 * Pick what was done, many at once: search (Polish letters optional),
 * category chips, "Najczęstsze" first, 48 px checkbox rows and "+ Wpisz
 * własną pozycję". It only reports ticks; the form keeps the lines.
 */
export function WorkPicker({
  catalog,
  categories,
  frequentIds,
  selectedIds,
  onToggle,
  onAddCustom,
}: {
  catalog: CatalogAction[];
  categories: { id: string; name: string }[];
  frequentIds: string[];
  selectedIds: ReadonlySet<string>;
  onToggle: (action: CatalogAction) => void;
  /** Optional "+ Wpisz własną pozycję" at the end (BatchEditor shows its own above the list). */
  onAddCustom?: () => void;
}) {
  const t = useTranslations("itemsBatch");
  const intervalText = useIntervalText();
  const id = useId();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const searching = query.trim().length > 0;
  const usedCategories = categories.filter((c) => catalog.some((a) => a.categoryId === c.id));
  const visible = catalog.filter((a) => (!searching || matchesSearch(a.namePl, query)) && (!category || a.categoryId === category));
  // "Najczęstsze" first, while the whole catalogue is shown.
  const frequent = !searching && !category ? frequentIds.map((fid) => catalog.find((a) => a.id === fid)).filter((a): a is CatalogAction => !!a) : [];
  const shownFrequent = new Set(frequent.map((a) => a.id));
  const groups = usedCategories
    .map((c) => ({ ...c, actions: visible.filter((a) => a.categoryId === c.id && !shownFrequent.has(a.id)) }))
    .filter((g) => g.actions.length > 0);
  const orphans = visible.filter((a) => !usedCategories.some((c) => c.id === a.categoryId) && !shownFrequent.has(a.id));

  const row = (a: CatalogAction) => {
    const on = selectedIds.has(a.id);
    const hint = intervalText(a);
    return (
      <li key={a.id}>
        <label
          className={`flex min-h-touch cursor-pointer items-center gap-3 rounded-card border px-4 py-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-red ${
            on ? "border-red bg-red/10" : "border-line hover:border-muted"
          }`}
        >
          <input type="checkbox" checked={on} onChange={() => onToggle(a)} className="h-5 w-5 shrink-0 accent-[var(--red)]" />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{a.namePl}</span>
            {hint && <span className="block text-[13px] text-muted">{hint}</span>}
          </span>
        </label>
      </li>
    );
  };

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor={`${id}-search`} className="label mb-2 block text-muted">
          {t("search")}
        </label>
        <input
          id={`${id}-search`}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          value={query}
          placeholder={t("searchPlaceholder")}
          onChange={(e) => setQuery(e.target.value)}
          // Enter searches; it never sends the form.
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
          className="block min-h-touch w-full rounded-[10px] border border-line bg-bg2 px-4 text-[17px] text-ink placeholder:text-muted/70 focus:border-muted focus:outline-none"
        />
      </div>

      {usedCategories.length > 1 && (
        <div role="group" aria-label={t("categories")} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
          {[{ id: "", name: t("allCategories") }, ...usedCategories].map((c) => (
            <button
              key={c.id || "all"}
              type="button"
              aria-pressed={category === c.id}
              onClick={() => setCategory(c.id)}
              className={`min-h-touch shrink-0 rounded-full border px-4 text-[15px] font-semibold transition-colors ${
                category === c.id ? "border-red bg-red/10 text-ink" : "border-line text-muted hover:border-muted hover:text-ink"
              }`}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      {frequent.length > 0 && (
        <section aria-labelledby={`${id}-frequent`}>
          <p id={`${id}-frequent`} className="label mb-2 text-muted">{t("frequent")}</p>
          <ul className="grid gap-2 sm:grid-cols-2">{frequent.map(row)}</ul>
        </section>
      )}
      {groups.map((g) => (
        <section key={g.id} aria-labelledby={`${id}-c-${g.id}`}>
          <p id={`${id}-c-${g.id}`} className="label mb-2 text-muted">{g.name}</p>
          <ul className="grid gap-2 sm:grid-cols-2">{g.actions.map(row)}</ul>
        </section>
      ))}
      {orphans.length > 0 && (
        <section aria-labelledby={`${id}-others`}>
          <p id={`${id}-others`} className="label mb-2 text-muted">{t("others")}</p>
          <ul className="grid gap-2 sm:grid-cols-2">{orphans.map(row)}</ul>
        </section>
      )}
      {searching && visible.length === 0 && <p className="text-muted">{t("searchEmpty", { q: query.trim() })}</p>}

      {onAddCustom && (
        <button type="button" onClick={onAddCustom} className="min-h-touch w-full rounded-full border border-dashed border-line px-4 font-semibold hover:border-muted">
          {t("custom")}
        </button>
      )}
    </div>
  );
}
