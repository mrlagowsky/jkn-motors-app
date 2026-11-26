"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { bool, formError, str, type FormState } from "@/server/actions";
import { dynamicRoute, requireStaff } from "@/server/auth/next";
import { validationError } from "@/server/errors";
import { intOrNull, mileageOrNull } from "@/server/form-input";
import { clearVehicleInterval, setVehicleInterval, type RecomputeResult } from "@/server/vehicles/intervals";

/**
 * "Zapisz" / "Przywróć z katalogu" on /pojazdy/[id]/interwal (F7). The service
 * checks who may change intervals, validates and records the audit. Back on
 * the Dane tab, unless the current due stayed as it was for a reason the
 * employee should read (typed by hand, or a booked reminder).
 */
export async function saveIntervalAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const vehicleId = str(form, "vehicleId");
  const serviceActionId = str(form, "serviceActionId");
  const applyToCurrent = bool(form, "apply");
  let recompute: RecomputeResult | null;
  try {
    if (str(form, "intent") === "reset") {
      ({ recompute } = await clearVehicleInterval(actor, { vehicleId, serviceActionId, applyToCurrent }));
    } else {
      // "10 000", "10.000" and "10000" are the same kilometres.
      const intervalKm = mileageOrNull(str(form, "intervalKm"));
      const intervalMonths = intOrNull(str(form, "intervalMonths"));
      const issues = [
        ...(intervalKm != null && Number.isNaN(intervalKm) ? [{ field: "intervalKm", code: "invalid" }] : []),
        ...(intervalMonths != null && Number.isNaN(intervalMonths) ? [{ field: "intervalMonths", code: "invalid" }] : []),
      ];
      if (issues.length) throw validationError(issues);
      ({ recompute } = await setVehicleInterval(actor, {
        vehicleId,
        serviceActionId,
        intervalKm,
        intervalMonths,
        note: str(form, "note") || null,
        applyToCurrent,
      }));
    }
  } catch (err) {
    return formError(err);
  }
  if (recompute?.manual || recompute?.booked) {
    const t = await getTranslations("intervalForm");
    return { ok: true, message: t(recompute.booked ? "savedBooked" : "savedManual") };
  }
  redirect(dynamicRoute(`/pojazdy/${vehicleId}?tab=dane#interwaly`));
}
