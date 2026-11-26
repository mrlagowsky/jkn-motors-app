"use client";

import { useTranslations } from "next-intl";
import { Field } from "@/components/ui/field";
import type { PartDraft } from "./batch-logic";

/**
 * The parts of one pozycja (name, brand, number, quantity). `posted`: the
 * inputs carry form names (the single item form); the batch form keeps them
 * in its own state and posts them as JSON.
 */
export function PartsEditor({
  idPrefix = "",
  parts,
  onChange,
  error,
  posted = false,
}: {
  idPrefix?: string;
  parts: PartDraft[];
  onChange: (parts: PartDraft[]) => void;
  error?: string;
  posted?: boolean;
}) {
  const t = useTranslations("itemForm");
  const set = (i: number, patch: Partial<PartDraft>) => onChange(parts.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const n = (name: string) => (posted ? name : undefined);
  return (
    <fieldset className="space-y-3">
      <legend className="label mb-1 text-muted">{t("parts")}</legend>
      {parts.map((p, i) => (
        <div key={i} className="grid grid-cols-2 gap-2 rounded-card border border-line p-3 sm:grid-cols-[2fr_1fr_1fr_80px_auto]">
          <Field id={`${idPrefix}pn-${i}`} name={n("part_name")} label={t("partName")} value={p.name} onChange={(e) => set(i, { name: e.target.value })} />
          <Field id={`${idPrefix}pb-${i}`} name={n("part_brand")} label={t("partBrand")} value={p.brand} onChange={(e) => set(i, { brand: e.target.value })} />
          <Field id={`${idPrefix}pno-${i}`} name={n("part_no")} label={t("partNo")} value={p.partNo} onChange={(e) => set(i, { partNo: e.target.value })} />
          <Field id={`${idPrefix}pq-${i}`} name={n("part_qty")} inputMode="decimal" label={t("partQty")} value={p.qty} onChange={(e) => set(i, { qty: e.target.value })} />
          <button type="button" onClick={() => onChange(parts.filter((_, j) => j !== i))} className="min-h-touch self-end text-[15px] text-muted underline">
            {t("removePart")}
          </button>
        </div>
      ))}
      {error && <p role="alert" className="text-danger">{error}</p>}
      <button type="button" onClick={() => onChange([...parts, { name: "", brand: "", partNo: "", qty: "1" }])} className="min-h-touch w-full rounded-full border border-dashed border-line font-semibold">
        + {t("addPart")}
      </button>
    </fieldset>
  );
}
