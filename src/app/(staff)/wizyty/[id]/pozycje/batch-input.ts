import "server-only";
import { z } from "zod";
import { str } from "@/server/actions";
import { validationError, type FieldIssue } from "@/server/errors";
import { decimalOrNull, mileageOrNull, moneyOrNull } from "@/server/form-input";
import { ITEM_KINDS, type ItemKind, type ItemLineInput } from "@/server/visits/items";

/**
 * The hidden `lines` field of "Dodaj pozycje" (batch-logic.ts serializeLines)
 * → domain lines. Every number is parsed like the single form's; a bad one
 * is reported on its own line ("lines.2.labourNetGrosze").
 */

const text = z.string().catch("");
const posted = z.object({
  serviceActionId: text,
  name: text,
  kind: text,
  component: text,
  description: text,
  parts: z.array(z.object({ name: text, brand: text, partNo: text, qty: text })).max(50).catch([]),
  labourHours: text,
  labourNet: text,
  partsNet: text,
  grossMax: text,
  priceEstimated: z.boolean().catch(false),
  torqueConfirmed: z.boolean().catch(false),
  due: z.object({ date: text, km: text }).nullable().catch(null),
  visible: z.boolean().catch(true),
  resolvesRecommendationId: text,
});

export function readBatchLines(form: FormData): ItemLineInput[] {
  let raw: unknown;
  try {
    raw = JSON.parse(str(form, "lines") || "[]");
  } catch {
    raw = [];
  }
  // A garbled field is "nothing selected"; the count rules (1..30) live in the domain.
  const parsed = z.array(z.unknown()).max(200).catch([]).parse(raw);
  const issues: FieldIssue[] = [];
  const lines = parsed.map((entry, i) => {
    const l = posted.parse(entry ?? {});
    const num = <T extends number | null>(v: T, field: string): T => {
      if (v != null && Number.isNaN(v)) issues.push({ field: `lines.${i}.${field}`, code: field === "nextDueKm" ? "invalid_mileage" : "invalid_amount" });
      return v;
    };
    const kind = l.kind as ItemKind;
    const line: ItemLineInput = {
      serviceActionId: l.serviceActionId || null,
      name: l.name,
      kind: ITEM_KINDS.includes(kind) ? kind : "other",
      component: l.component || null,
      description: l.description || null,
      parts: l.parts
        .filter((p) => p.name.trim())
        .map((p) => ({ name: p.name, brand: p.brand || null, partNo: p.partNo || null, qty: Number((p.qty || "1").replace(",", ".")) })),
      labourHours: num(decimalOrNull(l.labourHours), "labourHours"),
      labourNetGrosze: num(moneyOrNull(l.labourNet), "labourNetGrosze"),
      partsNetGrosze: num(moneyOrNull(l.partsNet), "partsNetGrosze"),
      grossMaxGrosze: num(moneyOrNull(l.grossMax), "grossMax"),
      priceEstimated: l.priceEstimated,
      torqueConfirmed: l.torqueConfirmed,
      visibleToCustomer: l.visible,
      resolvesRecommendationId: l.resolvesRecommendationId || null,
    };
    // Typed by hand (or cleared): sent as is; otherwise the domain counts it from the car's interval.
    if (l.due) {
      line.nextDueDate = l.due.date || null;
      line.nextDueKm = num(mileageOrNull(l.due.km), "nextDueKm");
    }
    return line;
  });
  if (issues.length) throw validationError(issues);
  return lines;
}

/** The shared VAT (%) of a batch; NaN is reported on "vatRate". */
export function readBatchVat(form: FormData): number | null {
  const v = decimalOrNull(str(form, "vatRate"));
  if (v != null && Number.isNaN(v)) throw validationError([{ field: "vatRate", code: "invalid_amount" }]);
  return v;
}
