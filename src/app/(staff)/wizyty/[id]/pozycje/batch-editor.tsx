"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Field, Select, TextArea, Toggle } from "@/components/ui/field";
import { formatKm, formatMoney, formatPriceRange } from "@/lib/format";
import { parseMoneyInput } from "@/lib/money";
import { addCustomLine, lineGross, previewDue, removeLine, toggleAction, updateLine, type BatchDraft, type BatchLine } from "./batch-logic";
import type { CatalogAction } from "./item-logic";
import { PartsEditor } from "./parts-editor";
import { useIntervalText, WorkPicker } from "./work-picker";

const KINDS = ["replaced", "repaired", "inspected", "adjusted", "cleaned_protected", "other"] as const;

/** Errors shown on the card itself; any other opens "Szczegóły". */
const CARD_FIELDS = new Set(["name", "labourNetGrosze", "partsNetGrosze", "grossMax", "serviceActionId"]);

export type TorqueMode = "off" | "optional" | "required";

const dots = (day: string) => day.split("-").reverse().join(".");

/**
 * "Wybierz pozycje" + "Wybrane": the picker, a sticky bar of what is ticked,
 * and one compact card per pozycja with its "Szczegóły". Shared by the
 * zlecenie's batch form and the one-screen historic entry.
 */
export function BatchEditor({
  draft,
  onChange,
  catalog,
  categories,
  frequentIds,
  dueAt,
  canEditCosts,
  labourRateGrosze,
  vatRate,
  torque,
  recommendations,
  errors,
  pickTitle,
}: {
  draft: BatchDraft;
  onChange: (next: (d: BatchDraft) => BatchDraft) => void;
  catalog: CatalogAction[];
  categories: { id: string; name: string }[];
  frequentIds: string[];
  /** The work day and mileage the next due counts from. */
  dueAt: { day: string; mileageInKm: number | null };
  canEditCosts: boolean;
  labourRateGrosze: number | null;
  vatRate: string;
  /** R5 tick: never on a historic entry; optional unless the admin enforces it. */
  torque: TorqueMode;
  recommendations: { id: string; title: string }[];
  /** Field errors by line uid (batch-logic lineErrors). */
  errors: Map<string, Record<string, string>>;
  pickTitle: string;
}) {
  const t = useTranslations("itemsBatch");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // The own pozycja just added: its name field takes the focus.
  const [focusUid, setFocusUid] = useState<string | null>(null);
  const selectedIds = new Set(draft.lines.map((l) => l.serviceActionId).filter(Boolean));
  const actionOf = (id: string) => catalog.find((a) => a.id === id) ?? null;
  // Own pozycje sit right under their button, the newest first, so typing 20–30 of them never needs scrolling.
  const ownLines = draft.lines.filter((l) => !l.serviceActionId).reverse();
  const catalogLines = draft.lines.filter((l) => l.serviceActionId);
  const addOwn = () => {
    setFocusUid(`c-${draft.nextCustom}`);
    onChange((d) => addCustomLine(d));
  };
  const card = (l: BatchLine) => (
    <LineCard
      key={l.uid}
      line={l}
      action={l.serviceActionId ? actionOf(l.serviceActionId) : null}
      errors={errors.get(l.uid) ?? {}}
      dueAt={dueAt}
      canEditCosts={canEditCosts}
      labourRateGrosze={labourRateGrosze}
      vatRate={vatRate}
      torque={torque}
      recommendations={recommendations}
      open={open.has(l.uid)}
      onOpen={(o) => setOpen((prev) => (o ? new Set([...prev, l.uid]) : new Set([...prev].filter((x) => x !== l.uid))))}
      onChange={(patch) => onChange((d) => updateLine(d, l.uid, patch))}
      onRemove={() => onChange((d) => removeLine(d, l.uid))}
      autoFocus={l.uid === focusUid}
      onEnter={l.serviceActionId ? undefined : addOwn}
    />
  );

  // A line whose detail fields have errors opens by itself.
  useEffect(() => {
    const withDetailErrors = [...errors.entries()].filter(([, e]) => Object.keys(e).some((f) => !CARD_FIELDS.has(f))).map(([uid]) => uid);
    if (withDetailErrors.length === 0) return;
    const id = window.setTimeout(() => setOpen((prev) => new Set([...prev, ...withDetailErrors])), 0);
    return () => window.clearTimeout(id);
  }, [errors]);

  return (
    <>
      <section aria-labelledby="pick-title" className="space-y-4">
        <Eyebrow>
          <span id="pick-title">{pickTitle}</span>
        </Eyebrow>
        {/*
          Always there while the picker shows, at the same height with 0 or more
          ticked: the first tick changes its content, never moves the list under
          the finger. It sticks below the "Jest nowa wersja" banner when that shows.
        */}
        <div
          data-testid="batch-selected-bar"
          className="sticky top-[var(--top-bar-h,0px)] z-20 -mx-4 border-b border-line bg-bg/95 px-4 py-2 backdrop-blur sm:mx-0 sm:rounded-card sm:border sm:px-3"
        >
          <p className="label mb-1 flex min-h-touch items-center justify-between gap-3 text-muted" aria-live="polite">
            <span>{t("selectedCount", { n: draft.lines.length })}</span>
            {catalogLines.length > 0 && (
              <a href="#wybrane" className="inline-flex min-h-touch items-center px-1 underline underline-offset-4">
                {t("selected")} ↓
              </a>
            )}
          </p>
          <ul className="flex min-h-touch gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
            {/* An empty chip at 0, with a chip's box (border + 48 px), so the row keeps its height. */}
            {draft.lines.length === 0 && (
              <li aria-hidden="true" className="inline-flex min-h-touch shrink-0 items-center rounded-full border border-dashed border-line">
                <span className="h-12 w-32" />
              </li>
            )}
            {draft.lines.map((l) => (
              <li key={l.uid} className="inline-flex min-h-touch shrink-0 items-center rounded-full border border-red/60 bg-red/10 pl-4 text-[15px] font-semibold">
                <span className="max-w-[12rem] truncate">{l.name.trim() || t("customUnnamed")}</span>
                <button
                  type="button"
                  aria-label={t("unselect", { name: l.name.trim() || t("customUnnamed") })}
                  onClick={() => onChange((d) => removeLine(d, l.uid))}
                  className="inline-flex h-12 w-12 items-center justify-center rounded-full text-xl text-muted hover:text-ink"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="space-y-3">
          {ownLines.length > 0 && (
            <div>
              <p className="label text-muted">{t("customListTitle", { n: ownLines.length })}</p>
              <p className="mt-1 text-[13px] text-muted">{t("customEnterHint")}</p>
            </div>
          )}
          <button type="button" onClick={addOwn} className="min-h-touch w-full rounded-full border border-dashed border-line px-4 font-semibold hover:border-muted">
            {t("custom")}
          </button>
          {ownLines.length > 0 && <ul className="space-y-3">{ownLines.map(card)}</ul>}
        </div>
        <WorkPicker
          catalog={catalog}
          categories={categories}
          frequentIds={frequentIds}
          selectedIds={selectedIds}
          onToggle={(a) => onChange((d) => toggleAction(d, a))}
        />
      </section>

      {(catalogLines.length > 0 || draft.lines.length === 0) && (
        <section id="wybrane" aria-labelledby="selected-title" className="scroll-mt-24 space-y-3">
          <Eyebrow>
            <span id="selected-title">
              {t("selected")} ({catalogLines.length})
            </span>
          </Eyebrow>
          {catalogLines.length === 0 ? (
            <p className="rounded-card border border-dashed border-line px-4 py-6 text-center text-muted">{t("noneSelected")}</p>
          ) : (
            <ul className="space-y-3">{catalogLines.map(card)}</ul>
          )}
        </section>
      )}
    </>
  );
}

function LineCard({
  line: l,
  action,
  errors: e,
  dueAt,
  canEditCosts,
  labourRateGrosze,
  vatRate,
  torque,
  recommendations,
  open,
  onOpen,
  onChange,
  onRemove,
  autoFocus = false,
  onEnter,
}: {
  autoFocus?: boolean;
  /** Own pozycja: Enter in its name adds the next one. */
  onEnter?: () => void;
  line: BatchLine;
  action: CatalogAction | null;
  errors: Record<string, string>;
  dueAt: { day: string; mileageInKm: number | null };
  canEditCosts: boolean;
  labourRateGrosze: number | null;
  vatRate: string;
  torque: TorqueMode;
  recommendations: { id: string; title: string }[];
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: (patch: Partial<BatchLine>) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("itemsBatch");
  const tf = useTranslations("itemForm");
  const tl = useTranslations("labels");
  const intervalText = useIntervalText();
  const p = `l-${l.uid}`;
  const custom = !l.serviceActionId;
  const due = previewDue(l, action, dueAt);
  const dueLabel = [due.date ? dots(due.date) : null, due.km != null ? formatKm(due.km) : null].filter(Boolean).join(" · ");
  const forCar = !l.due && action?.intervalSource === "vehicle" && dueLabel;
  const showTorque = torque !== "off" && !!action?.requiresTorque;
  const detailErrors = Object.keys(e).some((f) => !CARD_FIELDS.has(f));
  // The first edit of a due field takes over the computed values.
  const setDue = (patch: Partial<{ date: string; km: string }>) =>
    onChange({ due: { date: l.due?.date ?? due.date ?? "", km: l.due?.km ?? (due.km != null ? String(due.km) : ""), ...patch } });
  const gross = canEditCosts ? lineGross(l, vatRate, labourRateGrosze) : 0;
  useEffect(() => {
    if (autoFocus) document.getElementById(`${p}-name`)?.focus();
  }, [autoFocus, p]);
  const torqueToggle = (
    <div className={`rounded-card border px-4 ${torque === "required" && !l.torqueConfirmed ? "border-warning/70" : "border-line"}`}>
      <Toggle
        id={`${p}-torque`}
        label={tf("torque")}
        hint={torque === "required" ? t("torqueRequired") : t("torqueOptional")}
        checked={l.torqueConfirmed}
        onChange={(ev) => onChange({ torqueConfirmed: ev.target.checked })}
      />
      {e.torqueConfirmed && <p role="alert" className="pb-3 text-[15px] text-danger">{e.torqueConfirmed}</p>}
    </div>
  );

  return (
    <li className={`jkn-rise rounded-card border bg-bg2 p-4 ${Object.keys(e).length ? "border-danger/60" : "border-line"}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="label text-muted">{tl(`kinds.${l.kind}`)}</p>
          {custom ? (
            <Field
              id={`${p}-name`}
              label={t("customName")}
              value={l.name}
              enterKeyHint="next"
              autoComplete="off"
              onChange={(ev) => onChange({ name: ev.target.value })}
              // Enter never sends the whole form here: it opens the next own pozycja.
              onKeyDown={(ev) => {
                if (ev.key !== "Enter") return;
                ev.preventDefault();
                if (l.name.trim()) onEnter?.();
              }}
              error={e.name}
              className="mt-2"
            />
          ) : (
            <p className="font-bold">{l.name}</p>
          )}
          <p className="mt-1 text-[13px] text-muted">
            {dueLabel ? t("due", { due: dueLabel }) : t("dueNone")}
            {forCar ? ` · ${t("forCar")}` : ""}
          </p>
          {e.serviceActionId && <p role="alert" className="mt-1 text-[15px] text-danger">{e.serviceActionId}</p>}
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("unselect", { name: l.name.trim() || t("customUnnamed") })}
          className="-mt-2 -mr-2 inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-2xl text-muted hover:text-ink"
        >
          ×
        </button>
      </div>

      {canEditCosts && (
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Field id={`${p}-labour`} inputMode="decimal" label={`${tf("labourNet")} (${tl("zl")})`} value={l.labourNet} onChange={(ev) => onChange({ labourNet: ev.target.value })} error={e.labourNetGrosze} />
          <Field id={`${p}-parts-net`} inputMode="decimal" label={`${tf("partsNet")} (${tl("zl")})`} value={l.partsNet} onChange={(ev) => onChange({ partsNet: ev.target.value })} error={e.partsNetGrosze} />
          {gross > 0 && (
            <p className="col-span-2 text-[15px] text-muted">
              {tf("gross")}: {formatPriceRange(gross, parseMoneyInput(l.grossMax))}
            </p>
          )}
          {/* Price range and "koszt szacunkowy" (owner 15.12.2026). */}
          <Field
            id={`${p}-gross-max`}
            inputMode="decimal"
            label={`${tf("grossMax")} (${tl("zl")})`}
            value={l.grossMax}
            onChange={(ev) => onChange({ grossMax: ev.target.value })}
            error={e.grossMax}
          />
          <div className="self-end">
            <Toggle id={`${p}-estimated`} label={tf("priceEstimated")} checked={l.priceEstimated} onChange={(ev) => onChange({ priceEstimated: ev.target.checked })} />
          </div>
        </div>
      )}
      {showTorque && torque === "required" && <div className="mt-3">{torqueToggle}</div>}

      <details open={open} onToggle={(ev) => onOpen((ev.currentTarget as HTMLDetailsElement).open)} className="group mt-2">
        <summary className={`inline-flex min-h-touch cursor-pointer list-none items-center gap-2 font-semibold [&::-webkit-details-marker]:hidden ${detailErrors ? "text-danger" : "text-muted hover:text-ink"}`}>
          <span aria-hidden="true" className="transition-transform duration-200 group-open:rotate-90">›</span>
          {detailErrors ? t("detailsWithErrors") : t("details")}
        </summary>
        <div className="jkn-pop space-y-4 pt-2">
          {!custom && <Field id={`${p}-name`} label={tf("name")} value={l.name} onChange={(ev) => onChange({ name: ev.target.value })} error={e.name} />}
          <Select id={`${p}-kind`} label={tf("kind")} value={l.kind} onChange={(ev) => onChange({ kind: ev.target.value })} error={e.kind}>
            {KINDS.map((k) => (
              <option key={k} value={k}>{tl(`kinds.${k}`)}</option>
            ))}
          </Select>
          <Field id={`${p}-component`} label={tf("component")} value={l.component} onChange={(ev) => onChange({ component: ev.target.value })} />
          <TextArea id={`${p}-description`} label={tf("description")} rows={2} value={l.description} onChange={(ev) => onChange({ description: ev.target.value })} />
          <PartsEditor idPrefix={`${p}-`} parts={l.parts} onChange={(parts) => onChange({ parts })} error={e.parts} />
          <Field
            id={`${p}-hours`}
            inputMode="decimal"
            label={tf("labourHours")}
            hint={canEditCosts && labourRateGrosze != null ? `${tf("labourHint")} (${formatMoney(labourRateGrosze)}/h)` : undefined}
            value={l.labourHours}
            onChange={(ev) => onChange({ labourHours: ev.target.value })}
            error={e.labourHours}
          />
          <fieldset className="space-y-2">
            <legend className="label mb-1 text-muted">{tf("nextDue")}</legend>
            <p className="text-[15px] text-muted">
              {intervalText(action) ? `${intervalText(action)}. ` : ""}
              {t("dueAuto")}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <Field id={`${p}-due-date`} type="date" label={tf("nextDueDate")} value={l.due ? l.due.date : (due.date ?? "")} onChange={(ev) => setDue({ date: ev.target.value })} error={e.nextDueDate} />
              <Field id={`${p}-due-km`} inputMode="numeric" label={tf("nextDueKm")} value={l.due ? l.due.km : due.km != null ? String(due.km) : ""} onChange={(ev) => setDue({ km: ev.target.value })} error={e.nextDueKm} />
            </div>
          </fieldset>
          {showTorque && torque === "optional" && torqueToggle}
          {recommendations.length > 0 && (
            <Select id={`${p}-rec`} label={tf("resolves")} value={l.resolvesRecommendationId} onChange={(ev) => onChange({ resolvesRecommendationId: ev.target.value })} error={e.resolvesRecommendationId}>
              <option value="">—</option>
              {recommendations.map((r) => (
                <option key={r.id} value={r.id}>{r.title}</option>
              ))}
            </Select>
          )}
          <Toggle id={`${p}-visible`} label={tf("visible")} checked={l.visible} onChange={(ev) => onChange({ visible: ev.target.checked })} />
        </div>
      </details>
    </li>
  );
}
