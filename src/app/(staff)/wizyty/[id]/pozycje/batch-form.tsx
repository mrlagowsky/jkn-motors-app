"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Field, Select, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { saveItemsAction } from "./actions";
import { BatchEditor, type TorqueMode } from "./batch-editor";
import { BatchFooter } from "./batch-footer";
import {
  batchBase,
  batchDraftKey,
  batchGross,
  lineErrors,
  serializeLines,
  setAllVisible,
  staffName,
  withPreselected,
  type BatchDraft,
  type StaffOption,
} from "./batch-logic";
import type { CatalogAction } from "./item-logic";
import { useBatchDraft } from "./use-batch-draft";

const R2_METHODS = ["in_scope", "quote", "in_person", "phone", "sms", "app"] as const;


/**
 * "Dodaj pozycje" on a zlecenie (owner feedback 26.11.2026, main priority):
 * tick several catalogue actions or type own pozycje, adjust each in its
 * card, set what they share once, save them in one go.
 */
export function ItemsBatchForm({
  visitId,
  initial,
  today,
  backfill,
  visitItems,
  catalog,
  categories,
  frequentIds,
  staff,
  canEditCosts,
  labourRateGrosze,
  needsExtraApproval,
  torqueRequired,
  mileageInKm,
  recommendations,
}: {
  visitId: string;
  initial: BatchDraft;
  /** YYYY-MM-DD in Warsaw. */
  today: string;
  /** A historic entry: its day (the pozycje take it) and the other workshop. */
  backfill: { day: string; external: string | null } | null;
  visitItems: { id: string; name: string }[];
  catalog: CatalogAction[];
  categories: { id: string; name: string }[];
  frequentIds: string[];
  staff: StaffOption[];
  canEditCosts: boolean;
  labourRateGrosze: number | null;
  needsExtraApproval: boolean;
  torqueRequired: boolean;
  mileageInKm: number | null;
  recommendations: { id: string; title: string }[];
}) {
  const t = useTranslations("itemsBatch");
  const tf = useTranslations("itemForm");
  const tv = useTranslations("visit");
  const tl = useTranslations("labels");
  const { state, formProps } = useServerForm(saveItemsAction, { resetOnSuccess: false });
  // One draft per zlecenie, whichever way in (plain or a quick-add chip): a chip never drops it.
  const base = useMemo(() => batchBase(initial), [initial]);
  const draft = useBatchDraft<BatchDraft>({
    storageKey: batchDraftKey(visitId),
    initial,
    base,
    merge: (stored) => withPreselected(stored, initial),
    current: visitItems,
    names: (d) => d.lines.map((l) => l.name),
  });
  const d = draft.value;
  // The lines' order when they were sent: the server's "lines.2.name" errors refer to it.
  const [sentUids, setSentUids] = useState<string[]>([]);
  const errors = useMemo(() => lineErrors(state.fieldErrors, sentUids), [state.fieldErrors, sentUids]);
  const f = state.fieldErrors ?? {};
  const setShared = (patch: Partial<BatchDraft["shared"]>) => draft.edit((p) => ({ ...p, shared: { ...p.shared, ...patch } }));

  const day = backfill ? backfill.day : d.shared.performedAt || today;
  const torque: TorqueMode = backfill ? "off" : torqueRequired ? "required" : "optional";
  const n = d.lines.length;

  return (
    <ServerForm
      form={formProps}
      className="space-y-8"
      onSubmit={() => {
        setSentUids(d.lines.map((l) => l.uid));
        draft.keepOnSubmit();
      }}
    >
      {draft.restored && (
        <Notice tone="info">
          <span className="flex flex-wrap items-center justify-between gap-x-4">
            <span>{tf("draftRestored")}</span>
            <button type="button" onClick={draft.discard} className="min-h-touch font-semibold underline underline-offset-4">
              {tf("discardDraft")}
            </button>
          </span>
        </Notice>
      )}
      <input type="hidden" name="visitId" value={visitId} />
      <input type="hidden" name="batchId" value={draft.batchId} />
      <input type="hidden" name="lines" value={serializeLines(d.lines)} />

      <BatchEditor
        draft={d}
        onChange={draft.edit}
        catalog={catalog}
        categories={categories}
        frequentIds={frequentIds}
        dueAt={{ day, mileageInKm }}
        canEditCosts={canEditCosts}
        labourRateGrosze={labourRateGrosze}
        vatRate={d.shared.vatRate}
        torque={torque}
        recommendations={recommendations}
        errors={errors}
        pickTitle={t("pick")}
      />

      <section aria-labelledby="shared-title" className="space-y-4">
        <Eyebrow>
          <span id="shared-title">{t("shared")}</span>
        </Eyebrow>
        <Select id="performedBy" name="performedBy" label={tf("performedBy")} value={d.shared.performedBy} onChange={(e) => setShared({ performedBy: e.target.value })} error={f.performedBy}>
          <option value="">{backfill?.external ? tf("performerExternal", { name: backfill.external }) : backfill ? tf("performerUnknown") : tf("notPerformed")}</option>
          {staff.map((s) => (
            <option key={s.id} value={s.id}>{staffName(s)}</option>
          ))}
        </Select>
        {/* F5: a historic entry is one day; its pozycje take it. */}
        {!backfill && (
          <details className="group" open={!!f.performedAt || undefined}>
            <summary className="inline-flex min-h-touch cursor-pointer list-none items-center gap-2 font-semibold text-muted hover:text-ink [&::-webkit-details-marker]:hidden">
              <span aria-hidden="true" className="transition-transform duration-200 group-open:rotate-90">›</span>
              {t("performedAtOther")}
            </summary>
            <div className="jkn-pop pt-2">
              <Field id="performedAt" name="performedAt" type="date" max={today} label={tf("performedAt")} value={d.shared.performedAt} onChange={(e) => setShared({ performedAt: e.target.value })} error={f.performedAt} />
            </div>
          </details>
        )}
        <Toggle id="visibleToCustomer" label={tf("visible")} checked={d.shared.visibleToCustomer} onChange={(e) => draft.edit((p) => setAllVisible(p, e.target.checked))} />
        {canEditCosts && (
          <details className="group" open={!!f.vatRate || undefined}>
            <summary className="inline-flex min-h-touch cursor-pointer list-none items-center gap-2 font-semibold text-muted hover:text-ink [&::-webkit-details-marker]:hidden">
              <span aria-hidden="true" className="transition-transform duration-200 group-open:rotate-90">›</span>
              {t("vatOther", { rate: d.shared.vatRate })}
            </summary>
            <div className="jkn-pop space-y-2 pt-2">
              <Field id="vatRate" name="vatRate" inputMode="decimal" label={tf("vatRate")} value={d.shared.vatRate} onChange={(e) => setShared({ vatRate: e.target.value })} error={f.vatRate} />
            </div>
          </details>
        )}
        {canEditCosts && <p className="text-[15px] text-muted">{tf("costsHint")}</p>}

        {needsExtraApproval && (
          <fieldset className={`space-y-3 rounded-card border p-4 ${f.extraMethod ? "border-danger/70" : "border-warning/70"}`}>
            <legend className="label px-1 text-warning">{t("extraTitle")}</legend>
            <p className="text-[15px] text-muted">{t("extraHint")}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {R2_METHODS.map((m) => {
                const on = d.shared.extraMethod === m;
                return (
                  <label
                    key={m}
                    className={`flex min-h-touch cursor-pointer items-center gap-3 rounded-card border px-4 py-2 font-semibold transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-red ${
                      on ? "border-red bg-red/10" : "border-line hover:border-muted"
                    } ${m === "quote" || m === "in_scope" ? "sm:col-span-2" : ""}`}
                  >
                    <input type="radio" name="extraMethod" value={m} checked={on} onChange={() => setShared({ extraMethod: m })} className="h-5 w-5 shrink-0 accent-[var(--red)]" />
                    {tl(`approvalMethods.${m}`)}
                  </label>
                );
              })}
            </div>
            {f.extraMethod && <p role="alert" className="text-[15px] text-danger">{f.extraMethod}</p>}
            {d.shared.extraMethod === "quote" ? (
              <p className="text-[15px] text-muted">{tf("extraQuoteHint")}</p>
            ) : (
              <details className="group">
                <summary className="inline-flex min-h-touch cursor-pointer list-none items-center gap-2 font-semibold text-muted hover:text-ink [&::-webkit-details-marker]:hidden">
                  <span aria-hidden="true" className="transition-transform duration-200 group-open:rotate-90">›</span>
                  {t("extraDetails")}
                </summary>
                <div className="jkn-pop grid gap-3 pt-2 sm:grid-cols-2">
                  <Field id="extraAt" name="extraAt" type="datetime-local" label={tv("approvalAt")} value={d.shared.extraAt} onChange={(e) => setShared({ extraAt: e.target.value })} />
                  <Field id="extraNote" name="extraNote" label={tv("approvalNote")} value={d.shared.extraNote} onChange={(e) => setShared({ extraNote: e.target.value })} />
                </div>
              </details>
            )}
          </fieldset>
        )}
      </section>

      <BatchFooter label={n > 0 ? t("save", { n }) : t("saveNone")} gross={canEditCosts && n > 0 ? batchGross(d.lines, d.shared.vatRate, labourRateGrosze) : null} error={state.error} />
    </ServerForm>
  );
}
