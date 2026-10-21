"use server";

import { redirect } from "next/navigation";
import { dynamicRoute, requireStaff } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { intOrNull, moneyOrNull, readVehicleInput } from "@/server/form-input";
import { setCoverPhoto } from "@/server/media/service";
import { addManualReminder } from "@/server/reminders/service";
import { setVehicleArchived, updateVehicle } from "@/server/vehicles/service";
import { addRecommendation, setRecommendationStatus } from "@/server/visits/items";
import { checkIn } from "@/server/visits/service";
import { validationError } from "@/server/errors";
import { bool, formError, str, type FormState } from "@/server/actions";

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

export async function checkInAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const id = str(form, "vehicleId");
  let visitId: string;
  try {
    const backfill = bool(form, "backfill");
    const mileage = intOrNull(str(form, "mileage"));
    if (mileage != null && Number.isNaN(mileage)) throw validationError([{ field: "mileage", code: "invalid_mileage" }]);
    const visit = await checkIn(actor, id, {
      mileage: mileage == null ? null : { value: mileage, unit: str(form, "unit") === "mi" ? "mi" : "km" },
      customerRequest: str(form, "customerRequest") || null,
      eta: str(form, "eta") || null,
      assignedEmployeeIds: form.getAll("assigned").filter((v): v is string => typeof v === "string"),
      intakeChecked: form.getAll("intake").filter((v): v is string => typeof v === "string"),
      backfill: backfill ? { date: str(form, "backfillDate"), externalWorkshopName: str(form, "externalWorkshop") || null } : null,
    });
    visitId = visit.id;
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/wizyty/${visitId}`));
}

export async function addReminderAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const id = str(form, "vehicleId");
  try {
    const dueKm = intOrNull(str(form, "dueKm"));
    const dueDate = str(form, "dueDate") || null;
    const issues = [];
    if (!str(form, "title").trim()) issues.push({ field: "title", code: "required" });
    if (!dueDate && dueKm == null) issues.push({ field: "dueDate", code: "required" });
    if (dueKm != null && Number.isNaN(dueKm)) issues.push({ field: "dueKm", code: "invalid_mileage" });
    if (issues.length) throw validationError(issues);
    await addManualReminder(db, { vehicleId: id, title: str(form, "title").trim(), dueDate, dueKm, note: str(form, "note") || null, actorId: actor.user.id });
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
