"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Field, Select, TextArea, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { BatchEditor } from "@/app/(staff)/wizyty/[id]/pozycje/batch-editor";
import { BatchFooter } from "@/app/(staff)/wizyty/[id]/pozycje/batch-footer";
import {
  backfillDraftKey,
  batchGross,
  lineErrors,
  mileageKm,
  serializeLines,
  setAllVisible,
  staffName,
  type BatchDraft,
  type StaffOption,
} from "@/app/(staff)/wizyty/[id]/pozycje/batch-logic";
import type { CatalogAction } from "@/app/(staff)/wizyty/[id]/pozycje/item-logic";
import { useBatchDraft } from "@/app/(staff)/wizyty/[id]/pozycje/use-batch-draft";
import { backfillEntryAction } from "./backfill-actions";

/** The one-screen historic entry, all as typed. */
export type BackfillDraft = { date: string; workshop: string; mileage: string; unit: "km" | "mi"; request: string; batch: BatchDraft };

const NO_NAMES = () => [];

/**
 * A past record (spec §4) from a paper card or another workshop, with its
 * pozycje, in one submit: no order number, no R2/R5, no reason; the pozycje
 * take the entry's date. Saving with no pozycje is fine (add them later).
 */
export function BackfillForm({
  vehicleId,
  initial,
  today,
  entries,
  catalog,
  categories,
  frequentIds,
  staff,
  canEditCosts,
  labourRateGrosze,
}: {
  vehicleId: string;
  initial: BackfillDraft;
  /** YYYY-MM-DD in Warsaw. */
  today: string;
  /** The car's historic entries now (to drop a draft whose save went through). */
  entries: { id: string; name: string }[];
  catalog: CatalogAction[];
  categories: { id: string; name: string }[];
  frequentIds: string[];
  staff: StaffOption[];
  canEditCosts: boolean;
  labourRateGrosze: number | null;
}) {
  const t = useTranslations("checkIn");
  const tb = useTranslations("itemsBatch");
  const tf = useTranslations("itemForm");
  const tl = useTranslations("labels");
  const tv = useTranslations("vehicleForm");
  const { state, formProps } = useServerForm(backfillEntryAction, { resetOnSuccess: false });
  const draft = useBatchDraft<BackfillDraft>({ storageKey: backfillDraftKey(vehicleId), initial, current: entries, names: NO_NAMES });
  const d = draft.value;
  const f = state.fieldErrors ?? {};
  const [sentUids, setSentUids] = useState<string[]>([]);
  const errors = useMemo(() => lineErrors(state.fieldErrors, sentUids), [state.fieldErrors, sentUids]);
  const set = (patch: Partial<BackfillDraft>) => draft.edit((p) => ({ ...p, ...patch }));
  const editBatch = (next: (b: BatchDraft) => BatchDraft) => draft.edit((p) => ({ ...p, batch: next(p.batch) }));
  const workshop = d.workshop.trim();
  const n = d.batch.lines.length;

  return (
    <ServerForm
      form={formProps}
      className="space-y-8"
      onSubmit={() => {
        setSentUids(d.batch.lines.map((l) => l.uid));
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
      <input type="hidden" name="vehicleId" value={vehicleId} />
      <input type="hidden" name="backfill" value="1" />
      <input type="hidden" name="batchId" value={draft.batchId} />
      <input type="hidden" name="lines" value={serializeLines(d.batch.lines)} />

      <section aria-labelledby="when-title" className="space-y-4">
        <Eyebrow>
          <span id="when-title">{tb("backfillWhen")}</span>
        </Eyebrow>
        <Notice tone="info">{t("backfillLead")}</Notice>
        <Field id="backfillDate" name="backfillDate" type="date" max={today} label={t("backfillDate")} value={d.date} onChange={(e) => set({ date: e.target.value })} error={f.backfillDate} />
        <Field id="externalWorkshop" name="externalWorkshop" label={t("externalWorkshop")} value={d.workshop} onChange={(e) => set({ workshop: e.target.value })} />
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <Field id="mileage" name="mileage" inputMode="numeric" label={t("backfillMileage")} value={d.mileage} onChange={(e) => set({ mileage: e.target.value })} error={f.mileage} />
          <Select id="unit" name="unit" label={tv("unit")} value={d.unit} onChange={(e) => set({ unit: e.target.value === "mi" ? "mi" : "km" })}>
            <option value="km">{tl("km")}</option>
            <option value="mi">{tl("mi")}</option>
          </Select>
        </div>
        <TextArea id="customerRequest" name="customerRequest" label={t("customerRequest")} hint={t("customerRequestHint")} rows={2} value={d.request} onChange={(e) => set({ request: e.target.value })} />
      </section>

      <div className="space-y-3">
        <p className="text-[15px] text-muted">{tb("backfillItemsHint")}</p>
        <BatchEditor
          draft={d.batch}
          onChange={editBatch}
          catalog={catalog}
          categories={categories}
          frequentIds={frequentIds}
          // The pozycje are due again counted from the entry's day and mileage, as the server counts them.
          dueAt={{ day: d.date || today, mileageInKm: mileageKm(d.mileage, d.unit) }}
          canEditCosts={canEditCosts}
          labourRateGrosze={labourRateGrosze}
          vatRate={d.batch.shared.vatRate}
          torque="off"
          recommendations={[]}
          errors={errors}
          pickTitle={tb("backfillItems")}
        />
      </div>

      {n > 0 && (
        <section aria-labelledby="shared-title" className="space-y-4">
          <Eyebrow>
            <span id="shared-title">{tb("shared")}</span>
          </Eyebrow>
          <Select
            id="performedBy"
            name="performedBy"
            label={tf("performedBy")}
            value={d.batch.shared.performedBy}
            onChange={(e) => editBatch((b) => ({ ...b, shared: { ...b.shared, performedBy: e.target.value } }))}
            error={f.performedBy}
          >
            <option value="">{workshop ? tf("performerExternal", { name: workshop }) : tf("performerUnknown")}</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>{staffName(s)}</option>
            ))}
          </Select>
          <Toggle id="visibleToCustomer" label={tf("visible")} checked={d.batch.shared.visibleToCustomer} onChange={(e) => editBatch((b) => setAllVisible(b, e.target.checked))} />
          {canEditCosts && (
            <>
              <details className="group" open={!!f.vatRate || undefined}>
                <summary className="inline-flex min-h-touch cursor-pointer list-none items-center gap-2 font-semibold text-muted hover:text-ink [&::-webkit-details-marker]:hidden">
                  <span aria-hidden="true" className="transition-transform duration-200 group-open:rotate-90">›</span>
                  {tb("vatOther", { rate: d.batch.shared.vatRate })}
                </summary>
                <div className="jkn-pop pt-2">
                  <Field
                    id="vatRate"
                    name="vatRate"
                    inputMode="decimal"
                    label={tf("vatRate")}
                    value={d.batch.shared.vatRate}
                    onChange={(e) => editBatch((b) => ({ ...b, shared: { ...b.shared, vatRate: e.target.value } }))}
                    error={f.vatRate}
                  />
                </div>
              </details>
              <p className="text-[15px] text-muted">{tf("costsHint")}</p>
            </>
          )}
        </section>
      )}

      <BatchFooter label={tb("backfillSave", { n })} gross={canEditCosts && n > 0 ? batchGross(d.batch.lines, d.batch.shared.vatRate, labourRateGrosze) : null} error={state.error} />
    </ServerForm>
  );
}
