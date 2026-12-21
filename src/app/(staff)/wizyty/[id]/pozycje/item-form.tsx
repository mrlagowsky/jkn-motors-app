"use client";

import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Field, Select, TextArea, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { formatKm, formatMoney, formatPriceRange } from "@/lib/format";
import { grossOf, parseMoneyInput } from "@/lib/money";
import { saveItemAction } from "./actions";
import { staffName } from "./batch-logic";
import { draftKey, dueFrom, nextDueAfterDateChange, purgeOldDrafts, readDraft, restorable, sameValues, storedDraft, type CatalogAction, type ItemDraft } from "./item-logic";
import { PartsEditor } from "./parts-editor";

export type { CatalogAction, ItemDraft } from "./item-logic";

const KINDS = ["replaced", "repaired", "inspected", "adjusted", "cleaned_protected", "other"] as const;

export function ItemForm({
  visitId,
  itemId,
  prefill,
  initial,
  today,
  backfill,
  visitItems,
  catalog,
  categories,
  staff,
  canEditCosts,
  labourRateGrosze,
  needsExtraApproval,
  reasonRequired,
  torqueRequired,
  mileageInKm,
  recommendations,
}: {
  visitId: string;
  itemId: string | null;
  /** A new item pre-filled from the catalogue ("a-<action>") or a duplicate ("z-<item>"). */
  prefill: string | null;
  initial: ItemDraft;
  /** YYYY-MM-DD in Warsaw. */
  today: string;
  /** A past record: `external` the other workshop's name; `date` shown (the pozycja takes it); `dueBase` the day due dates count from. */
  backfill: { external: string | null; date: string; dueBase: string } | null;
  /** The visit's items now, to tell whether an interrupted save went through. */
  visitItems: { id: string; name: string }[];
  catalog: CatalogAction[];
  categories: { id: string; name: string }[];
  staff: { id: string; firstName: string; lastName: string }[];
  canEditCosts: boolean;
  labourRateGrosze: number | null;
  needsExtraApproval: boolean;
  /** Only to change work on a handed-over zlecenie (editReasonRequired). */
  reasonRequired: boolean;
  /** R5 enforced by the admin (checklists.torqueRequired); otherwise the tick is optional. */
  torqueRequired: boolean;
  mileageInKm: number | null;
  recommendations: { id: string; title: string }[];
}) {
  const t = useTranslations("itemForm");
  const tv = useTranslations("visit");
  const tl = useTranslations("labels");
  const tm = useTranslations("admin.catalog");
  // Controlled fields; a successful save redirects, so no reset.
  const { state, formProps } = useServerForm(saveItemAction, { resetOnSuccess: false });
  const [d, setD] = useState<ItemDraft>(initial);
  const [restored, setRestored] = useState(false);
  const key = draftKey(visitId, itemId, prefill);
  // Only what the user typed is a draft: opening the form and leaving stores nothing.
  const touched = useRef(false);
  const restoredFor = useRef<string | null>(null);
  const f = state.fieldErrors ?? {};

  // Visit drafts autosave, so a dropped connection never loses work (spec §13).
  useEffect(() => {
    if (restoredFor.current === key) return;
    const draft = ((): ItemDraft | null => {
      try {
        purgeOldDrafts(localStorage, Date.now());
        const stored = readDraft(localStorage.getItem(key));
        if (stored && restorable(stored, { initial, itemId, visitItems })) return stored.draft;
        // Stale (saved since, changed elsewhere) or nothing new: gone for good.
        if (stored) localStorage.removeItem(key);
      } catch {
        // Storage unavailable (private mode): drafts are a convenience only.
      }
      return null;
    })();
    if (!draft) {
      restoredFor.current = key;
      return;
    }
    // Deferred, so a Strict Mode re-run (which clears this timer) restores it too.
    const id = window.setTimeout(() => {
      restoredFor.current = key;
      touched.current = true;
      setD(draft);
      setRestored(true);
    }, 0);
    return () => window.clearTimeout(id);
  }, [key, initial, itemId, visitItems]);

  useEffect(() => {
    if (!touched.current) return;
    try {
      // Back to the starting values: nothing to keep.
      if (sameValues(d, initial)) localStorage.removeItem(key);
      else localStorage.setItem(key, storedDraft(initial, d, Date.now()));
    } catch {
      // ignore
    }
  }, [key, d, initial]);

  function discardDraft() {
    touched.current = false;
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
    setD(initial);
    setRestored(false);
  }

  const edit = (next: (prev: ItemDraft) => ItemDraft) => {
    touched.current = true;
    setD(next);
  };
  const set = <K extends keyof ItemDraft>(k: K, v: ItemDraft[K]) => edit((prev) => ({ ...prev, [k]: v }));
  const selected = catalog.find((a) => a.id === d.serviceActionId) ?? null;

  function pickAction(id: string) {
    const a = catalog.find((x) => x.id === id) ?? null;
    edit((prev) => {
      const prevAction = catalog.find((x) => x.id === prev.serviceActionId);
      return {
        ...prev,
        serviceActionId: id,
        name: !prev.name || prev.name === prevAction?.namePl ? a?.namePl ?? "" : prev.name,
        kind: a?.defaultKind ?? prev.kind,
        nextDueDate: a ? (dueFrom(backfill?.dueBase ?? (prev.performedAt || today), a) ?? "") : prev.nextDueDate,
        nextDueKm: a?.intervalKm && mileageInKm != null ? String(mileageInKm + a.intervalKm) : a ? "" : prev.nextDueKm,
      };
    });
  }

  /** Another date: the next date follows it, unless it was set by hand. */
  function pickPerformedAt(day: string) {
    edit((prev) => {
      const a = catalog.find((x) => x.id === prev.serviceActionId) ?? null;
      return { ...prev, performedAt: day, nextDueDate: nextDueAfterDateChange(prev, day, a, today) };
    });
  }

  const labour = useMemo(() => {
    const explicit = parseMoneyInput(d.labourNet);
    if (explicit != null) return explicit;
    const hours = Number(d.labourHours.replace(",", "."));
    return labourRateGrosze != null && Number.isFinite(hours) && hours > 0 ? Math.round(hours * labourRateGrosze) : 0;
  }, [d.labourNet, d.labourHours, labourRateGrosze]);
  const partsNet = parseMoneyInput(d.partsNet) ?? 0;
  const vat = Number(d.vatRate.replace(",", ".")) || 0;
  const gross = grossOf(labour + partsNet, vat);
  const grossMax = parseMoneyInput(d.grossMax);
  const interval = selected
    ? [selected.intervalMonths ? tm("months", { n: selected.intervalMonths }) : null, selected.intervalKm ? formatKm(selected.intervalKm) : null].filter(Boolean).join(" / ")
    : "";
  // R5 (owner decision 26.11.2026): the tick only for flagged actions, never on a historic entry.
  const showTorque = !!selected?.requiresTorque && !backfill;

  return (
    <ServerForm
      form={formProps}
      className="space-y-6"
      onSubmit={() => {
        // The draft stays until the save is known to have worked: a successful save leads away and
        // the next visit to this form drops the draft; a failed one (or a dropped connection) keeps it.
        if (!touched.current || sameValues(d, initial)) return;
        try {
          localStorage.setItem(key, storedDraft(initial, d, Date.now(), visitItems.map((i) => i.id)));
        } catch {
          // ignore
        }
      }}
    >
      {restored && (
        <Notice tone="info">
          <span className="flex flex-wrap items-center justify-between gap-x-4">
            <span>{t("draftRestored")}</span>
            <button type="button" onClick={discardDraft} className="min-h-touch font-semibold underline underline-offset-4">
              {t("discardDraft")}
            </button>
          </span>
        </Notice>
      )}
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <input type="hidden" name="visitId" value={visitId} />
      <input type="hidden" name="itemId" value={itemId ?? ""} />

      <Select id="serviceActionId" name="serviceActionId" label={t("action")} value={d.serviceActionId} onChange={(e) => pickAction(e.target.value)} disabled={!!itemId}>
        <option value="">{t("actionNone")}</option>
        {categories.map((c) => (
          <optgroup key={c.id} label={c.name}>
            {catalog.filter((a) => a.categoryId === c.id).map((a) => (
              <option key={a.id} value={a.id}>{a.namePl}</option>
            ))}
          </optgroup>
        ))}
      </Select>
      {itemId && <input type="hidden" name="serviceActionId" value={d.serviceActionId} />}
      <Field id="name" name="name" label={t("name")} value={d.name} onChange={(e) => set("name", e.target.value)} error={f.name} />
      <Select id="kind" name="kind" label={t("kind")} value={d.kind} onChange={(e) => set("kind", e.target.value)}>
        {KINDS.map((k) => (
          <option key={k} value={k}>{tl(`kinds.${k}`)}</option>
        ))}
      </Select>
      <Field id="component" name="component" label={t("component")} value={d.component} onChange={(e) => set("component", e.target.value)} />
      <TextArea id="description" name="description" label={t("description")} rows={3} value={d.description} onChange={(e) => set("description", e.target.value)} />

      <PartsEditor parts={d.parts} onChange={(parts) => set("parts", parts)} error={f.parts} posted />

      {canEditCosts ? (
        <fieldset className="space-y-3 rounded-card border border-line p-4">
          <legend className="label px-1 text-muted">{t("costs")}</legend>
          <p className="text-[15px] text-muted">{t("costsHint")}</p>
          <div className="grid grid-cols-2 gap-3">
            <Field id="labourHours" name="labourHours" inputMode="decimal" label={t("labourHours")} value={d.labourHours} onChange={(e) => set("labourHours", e.target.value)} error={f.labourHours} />
            <Field
              id="labourNet"
              name="labourNet"
              inputMode="decimal"
              label={`${t("labourNet")} (${tl("zl")})`}
              hint={labourRateGrosze != null ? `${t("labourHint")} (${formatMoney(labourRateGrosze)}/h)` : t("labourRateMissing")}
              value={d.labourNet}
              onChange={(e) => set("labourNet", e.target.value)}
              error={f.labourNetGrosze}
            />
            <Field id="partsNet" name="partsNet" inputMode="decimal" label={`${t("partsNet")} (${tl("zl")})`} value={d.partsNet} onChange={(e) => set("partsNet", e.target.value)} error={f.partsNetGrosze} />
            <Field id="vatRate" name="vatRate" inputMode="decimal" label={t("vatRate")} value={d.vatRate} onChange={(e) => set("vatRate", e.target.value)} error={f.vatRate} />
          </div>
          <p className="display text-xl">
            {t("gross")}: {formatPriceRange(gross, grossMax && grossMax > gross ? grossMax : null)}
          </p>
          {/* Owner 15.12.2026: a range ("od … do …") instead of one price, and "koszt szacunkowy" for the customer. */}
          <Field
            id="grossMax"
            name="grossMax"
            inputMode="decimal"
            label={`${t("grossMax")} (${tl("zl")})`}
            hint={t("grossMaxHint")}
            value={d.grossMax}
            onChange={(e) => set("grossMax", e.target.value)}
            error={f.grossMax}
          />
          <Toggle
            id="priceEstimated"
            name="priceEstimated"
            label={t("priceEstimated")}
            hint={t("priceEstimatedHint")}
            checked={d.priceEstimated}
            onChange={(e) => set("priceEstimated", e.target.checked)}
          />
        </fieldset>
      ) : (
        <Field id="labourHours" name="labourHours" inputMode="decimal" label={t("labourHours")} value={d.labourHours} onChange={(e) => set("labourHours", e.target.value)} />
      )}

      {backfill ? (
        <div className="space-y-2">
          <Select id="performedBy" name="performedBy" label={t("performedBy")} value={d.performedBy} onChange={(e) => set("performedBy", e.target.value)}>
            <option value="">{backfill.external ? t("performerExternal", { name: backfill.external }) : t("performerUnknown")}</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>{staffName(s)}</option>
            ))}
          </Select>
          {/* F5: one date per historic entry; its pozycje take it. */}
          <p className="text-[15px] text-muted">{t("backfillDate", { date: backfill.date })}</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Select id="performedBy" name="performedBy" label={t("performedBy")} value={d.performedBy} onChange={(e) => set("performedBy", e.target.value)}>
            <option value="">{t("notPerformed")}</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>{staffName(s)}</option>
            ))}
          </Select>
          <Field id="performedAt" name="performedAt" type="date" label={t("performedAt")} value={d.performedAt} onChange={(e) => pickPerformedAt(e.target.value)} />
        </div>
      )}

      {showTorque ? (
        <div className={`rounded-card border px-4 ${torqueRequired && !d.torqueConfirmed ? "border-warning/70" : "border-line"}`}>
          <Toggle
            id="torqueConfirmed"
            name="torqueConfirmed"
            label={t("torque")}
            hint={torqueRequired ? t("torqueRequired") : t("torqueOptional")}
            checked={d.torqueConfirmed}
            onChange={(e) => set("torqueConfirmed", e.target.checked)}
          />
        </div>
      ) : (
        // Not asked here: an earlier tick stays as it was.
        d.torqueConfirmed && <input type="hidden" name="torqueConfirmed" value="1" />
      )}

      {needsExtraApproval && (
        <fieldset className="space-y-3 rounded-card border border-warning/70 p-4">
          <legend className="label px-1 text-warning">{t("extraTitle")}</legend>
          <p className="text-[15px] text-muted">{t("extraHint")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select id="extraMethod" name="extraMethod" label={tv("approvalMethod")} value={d.extraMethod} onChange={(e) => set("extraMethod", e.target.value)}>
              <option value="">—</option>
              {/* "quote": the item waits; the customer decides on the additional quote in the app. */}
              {(["quote", "in_scope", "in_person", "phone", "sms", "app"] as const).map((m) => (
                <option key={m} value={m}>{tl(`approvalMethods.${m}`)}</option>
              ))}
            </Select>
            {d.extraMethod !== "quote" && (
              <Field id="extraAt" name="extraAt" type="datetime-local" label={tv("approvalAt")} value={d.extraAt} onChange={(e) => set("extraAt", e.target.value)} />
            )}
          </div>
          {d.extraMethod === "quote" ? (
            <p className="text-[15px] text-muted">{t("extraQuoteHint")}</p>
          ) : (
            <Field id="extraNote" name="extraNote" label={tv("approvalNote")} value={d.extraNote} onChange={(e) => set("extraNote", e.target.value)} />
          )}
        </fieldset>
      )}

      <fieldset className="space-y-3">
        <legend className="label mb-1 text-muted">{t("nextDue")}</legend>
        {interval && <p className="text-[15px] text-muted">{selected?.intervalSource === "vehicle" ? t("nextDueHintVehicle", { interval }) : t("nextDueHint", { interval })}</p>}
        <div className="grid grid-cols-2 gap-3">
          <Field id="nextDueDate" name="nextDueDate" type="date" label={t("nextDueDate")} value={d.nextDueDate} onChange={(e) => set("nextDueDate", e.target.value)} error={f.nextDueDate} />
          <Field id="nextDueKm" name="nextDueKm" inputMode="numeric" label={t("nextDueKm")} value={d.nextDueKm} onChange={(e) => set("nextDueKm", e.target.value)} error={f.nextDueKm} />
        </div>
      </fieldset>

      {recommendations.length > 0 && (
        <Select id="resolvesRecommendationId" name="resolvesRecommendationId" label={t("resolves")} value={d.resolvesRecommendationId} onChange={(e) => set("resolvesRecommendationId", e.target.value)}>
          <option value="">—</option>
          {recommendations.map((r) => (
            <option key={r.id} value={r.id}>{r.title}</option>
          ))}
        </Select>
      )}
      <Toggle id="visibleToCustomer" name="visibleToCustomer" label={t("visible")} checked={d.visibleToCustomer} onChange={(e) => set("visibleToCustomer", e.target.checked)} />
      {reasonRequired && <Field id="editReason" name="editReason" label={tv("editReason")} value={d.editReason} onChange={(e) => set("editReason", e.target.value)} error={f.editReason} />}
      <SubmitButton>{t("save")}</SubmitButton>
    </ServerForm>
  );
}
