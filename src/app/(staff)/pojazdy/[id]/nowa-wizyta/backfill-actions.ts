"use server";

import { redirect, RedirectType } from "next/navigation";
import { formError, str, type FormState } from "@/server/actions";
import { dynamicRoute, requireStaff } from "@/server/auth/next";
import { validationError } from "@/server/errors";
import { mileageOrNull } from "@/server/form-input";
import { addBackfillEntry } from "@/server/visits/items";
import { readBatchLines, readBatchVat } from "@/app/(staff)/wizyty/[id]/pozycje/batch-input";

/**
 * "Dodaj wpis historyczny": a past record from paper cards or another
 * workshop (no order number) and its pozycje, in one transaction. A form
 * from before 1.1.0 (no `lines`) still saves the entry alone.
 */
export async function backfillEntryAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const id = str(form, "vehicleId");
  let visitId: string;
  try {
    // Thousands separators as at the live check-in ("152.000", "152 000").
    const mileage = mileageOrNull(str(form, "mileage"));
    if (mileage != null && Number.isNaN(mileage)) throw validationError([{ field: "mileage", code: "invalid_mileage" }]);
    const result = await addBackfillEntry(actor, id, {
      date: str(form, "backfillDate"),
      externalWorkshopName: str(form, "externalWorkshop") || null,
      mileage: mileage == null ? null : { value: mileage, unit: str(form, "unit") === "mi" ? "mi" : "km" },
      customerRequest: str(form, "customerRequest") || null,
      items: {
        batchId: str(form, "batchId") || null,
        // Empty: unknown (or the other workshop) — never the person typing the card in.
        shared: { performedBy: str(form, "performedBy") || null, vatRate: readBatchVat(form) },
        lines: readBatchLines(form),
      },
    });
    visitId = result.visitId;
  } catch (err) {
    return formError(err);
  }
  // Straight to its pozycje. Replace: "back" never reopens the sent form.
  redirect(dynamicRoute(`/wizyty/${visitId}?tab=pozycje`), RedirectType.replace);
}
