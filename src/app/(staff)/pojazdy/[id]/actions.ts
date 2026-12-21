"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { isWorkshopView } from "@/lib/capabilities";
import { dynamicRoute, requireStaff } from "@/server/auth/next";
import { intOrNull, mileageOrNull, moneyOrNull, readIntakeProtocol, readVehicleInput } from "@/server/form-input";
import { setCoverPhoto } from "@/server/media/service";
import { createManualReminder } from "@/server/reminders/service";
import { setVehicleArchived, updateVehicle } from "@/server/vehicles/service";
import { addRecommendation, setRecommendationStatus } from "@/server/visits/items";
import { checkIn } from "@/server/visits/service";
import { isDomainError, validationError } from "@/server/errors";
import { bool, formError, str, type FormState } from "@/server/actions";
import { backfillEntryAction } from "./nowa-wizyta/backfill-actions";

export async function updateVehicleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const id = str(form, "id");
  try {
    await updateVehicle(actor, id, readVehicleInput(form));
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/pojazdy/${id}?tab=dane`));
}

export async function archiveVehicleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  try {
    await setVehicleArchived(actor, str(form, "id"), str(form, "archived") === "1", str(form, "reason") || null);
    return { ok: true };
  } catch (err) {
    return formError(err);
  }
}

/**
 * Live check-in. Historic entries: nowa-wizyta/backfill-actions.ts (backfillEntryAction).
 * Mileage may be typed with thousands separators ("152.000"). In the workshop
 * view there is no ETA and the car is assigned to the person checking it in.
 * A car already in comes back with a link to its zlecenie (data.activeVisitId).
 */
export async function checkInAction(_prev: FormState, form: FormData): Promise<FormState> {
  // A check-in page still open from before 1.1 posts historic entries here too.
  if (bool(form, "backfill")) return backfillEntryAction(_prev, form);
  const actor = await requireStaff();
  const id = str(form, "vehicleId");
  const workshop = isWorkshopView(actor.user);
  let visitId: string;
  try {
    const mileage = mileageOrNull(str(form, "mileage"));
    if (mileage != null && Number.isNaN(mileage)) throw validationError([{ field: "mileage", code: "invalid_mileage" }]);
    const visit = await checkIn(actor, id, {
      mileage: mileage == null ? null : { value: mileage, unit: str(form, "unit") === "mi" ? "mi" : "km" },
      customerRequest: str(form, "customerRequest") || null,
      eta: workshop ? null : str(form, "eta") || null,
      assignedEmployeeIds: workshop ? [actor.user.id] : form.getAll("assigned").filter((v): v is string => typeof v === "string"),
      intakeChecked: form.getAll("intake").filter((v): v is string => typeof v === "string"),
      // "Nie łącz z rezerwacją": the booking (or the date confirmed on a request) stays as it is.
      appointmentId: bool(form, "noBooking") ? null : str(form, "appointmentId") || null,
      requestId: bool(form, "noBooking") ? null : str(form, "requestId") || null,
      protocol: readIntakeProtocol(form),
    });
    visitId = visit.id;
  } catch (err) {
    if (isDomainError(err) && err.code === "invalid_state" && typeof err.details?.activeVisitId === "string") {
      const t = await getTranslations("checkIn");
      return { ok: false, error: t("alreadyIn"), data: { activeVisitId: err.details.activeVisitId } };
    }
    const state = await formError(err);
    // The service names the list "assignedEmployeeIds"; the checkboxes are "assigned".
    if (state.fieldErrors?.assignedEmployeeIds) {
      const { assignedEmployeeIds, ...rest } = state.fieldErrors;
      state.fieldErrors = { ...rest, assigned: assignedEmployeeIds };
    }
    return state;
  }
  redirect(dynamicRoute(`/wizyty/${visitId}`));
}

export async function addReminderAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const id = str(form, "vehicleId");
  try {
    await createManualReminder(actor, {
      vehicleId: id,
      title: str(form, "title"),
      dueDate: str(form, "dueDate") || null,
      dueKm: intOrNull(str(form, "dueKm")),
      note: str(form, "note") || null,
    });
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/pojazdy/${id}?tab=przypomnienia`));
}

export async function addRecommendationAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const vehicleId = str(form, "vehicleId");
  const visitId = str(form, "visitId") || null;
  try {
    const dueKm = intOrNull(str(form, "dueKm"));
    const costMin = moneyOrNull(str(form, "costMin"));
    const costMax = moneyOrNull(str(form, "costMax"));
    if ([dueKm, costMin, costMax].some((n) => n != null && Number.isNaN(n))) throw validationError([{ field: "dueKm", code: "invalid" }]);
    const sev = str(form, "severity");
    await addRecommendation(actor, vehicleId, visitId, {
      title: str(form, "title"),
      reason: str(form, "reason") || null,
      severity: sev === "urgent" || sev === "monitor" ? sev : "soon",
      dueDate: str(form, "dueDate") || null,
      dueKm,
      costMinGrosze: costMin,
      costMaxGrosze: costMax,
      visibleToCustomer: bool(form, "visibleToCustomer"),
    });
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(visitId ? `/wizyty/${visitId}?tab=przeglad` : `/pojazdy/${vehicleId}?tab=rekomendacje`));
}

export async function recommendationStatusAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  try {
    const s = str(form, "status");
    const status = s === "scheduled" || s === "done" || s === "declined" ? s : "open";
    await setRecommendationStatus(actor, str(form, "id"), status, str(form, "reason") || null);
    return { ok: true };
  } catch (err) {
    return formError(err);
  }
}

export async function setCoverAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  try {
    await setCoverPhoto(actor, str(form, "vehicleId"), str(form, "assetId"));
    return { ok: true };
  } catch (err) {
    return formError(err);
  }
}
