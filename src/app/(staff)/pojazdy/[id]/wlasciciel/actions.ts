"use server";

import { redirect } from "next/navigation";
import { checkVin } from "@/lib/vehicle";
import { dynamicRoute, requireAdmin, requireStaff } from "@/server/auth/next";
import { DomainError, isDomainError } from "@/server/errors";
import { searchVehicles, type VehicleSearchRow } from "@/server/search/service";
import { attachVehicle, detachVehicle } from "@/server/vehicles/transfer";
import { formError, str, type FormState } from "@/server/actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** These forms have no field to show a validation issue on (e.g. "in the workshop"): it becomes the message. */
async function ownerError(err: unknown): Promise<FormState> {
  const state = await formError(err);
  const first = state.fieldErrors ? Object.values(state.fieldErrors)[0] : undefined;
  return first ? { ...state, error: first, fieldErrors: {} } : state;
}

/** "Odepnij od klienta (sprzedane)" on the car's Dane tab (admin; reason optional; no message to anyone). */
export async function detachVehicleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await detachVehicle(actor, str(form, "vehicleId"), { reason: str(form, "reason") || null });
    return { ok: true };
  } catch (err) {
    return ownerError(err);
  }
}

/** "Przypisz" on /pojazdy/[id]/wlasciciel (admin, 2FA again): back to the car's Dane tab. */
export async function attachVehicleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const id = str(form, "vehicleId");
  if (!UUID.test(id)) return formError(new DomainError("not_found"));
  try {
    await attachVehicle(actor, id, str(form, "customerId"), { reason: str(form, "reason") || null });
  } catch (err) {
    if (isDomainError(err) && err.code === "step_up_required") {
      redirect(dynamicRoute(`/zespol/potwierdz?next=${encodeURIComponent(`/pojazdy/${id}/wlasciciel`)}`));
    }
    return ownerError(err);
  }
  redirect(dynamicRoute(`/pojazdy/${id}?tab=dane`));
}

/** "Auta bez właściciela" in the staff search (plate, VIN or its tail, make, model). */
export async function ownerlessSearchAction(q: string): Promise<VehicleSearchRow[]> {
  const actor = await requireStaff();
  const value = String(q ?? "").trim().slice(0, 100);
  if (value.length < 2) return [];
  return searchVehicles(actor, value, { ownerless: true, limit: 8 });
}

/** New-customer flow: the typed VIN belongs to a car without an owner. */
export async function ownerlessVinAction(vin: string): Promise<VehicleSearchRow | null> {
  const actor = await requireStaff();
  const check = checkVin(String(vin ?? "").slice(0, 30));
  if (!check.ok) return null;
  const [row] = await searchVehicles(actor, check.vin, { ownerless: true, limit: 1 });
  return row ?? null;
}
