"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { formatPhone } from "@/lib/identity";
import { dynamicRoute, requireAdmin, requireCapability, requireOfficeView } from "@/server/auth/next";
import { DomainError, isDomainError } from "@/server/errors";
import { anonymiseCustomer } from "@/server/rodo/service";
import { recordConsentsOnStaffDevice, resendInvite, setVip, updateCustomer } from "@/server/customers/service";
import { readConsents, readCustomerInput, readVehicleInput } from "@/server/form-input";
import { sendCustomSms } from "@/server/messaging/custom-sms";
import { createVehicle } from "@/server/vehicles/service";
import { transferVehicle } from "@/server/vehicles/transfer";
import { bool, formError, str, type FormState } from "@/server/actions";

export async function setVipAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    await setVip(actor, str(form, "id"), bool(form, "vip"), str(form, "vipNote") || null, str(form, "contactPersonId") || null);
    return { ok: true };
  } catch (err) {
    return formError(err);
  }
}

export async function resendInviteAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    const r = await resendInvite(actor, str(form, "id"));
    const t = await getTranslations("customerCard");
    if (!r.channel) return { ok: false, error: t("inviteNotSent") };
    return { ok: true, message: t("inviteResent", { to: r.channel === "sms" ? formatPhone(r.to) : r.to }) };
  } catch (err) {
    return formError(err);
  }
}

export async function updateCustomerAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  const id = str(form, "id");
  try {
    const { vip: _v, vipNote: _n, ...input } = readCustomerInput(form);
    await updateCustomer(actor, id, input);
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/klienci/${id}`));
}

/** The customer sets their consents on the staff phone handed to them (spec §3). */
export async function consentsHandoverAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  const id = str(form, "id");
  try {
    await recordConsentsOnStaffDevice(actor, id, readConsents(form));
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/klienci/${id}`));
}

/** "Wyślij SMS" (spec §6): one SMS to this customer, back to the card on success. */
export async function sendSmsAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  const id = str(form, "id");
  try {
    await sendCustomSms(actor, id, {
      text: str(form, "text"),
      vehicleId: str(form, "vehicleId") || null,
      templateKey: str(form, "templateKey") || null,
      transliterate: bool(form, "transliterate"),
    });
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/klienci/${id}?sent=sms`));
}

/** RODO: anonymise the customer (admin, 2FA again, reason required). */
export async function anonymiseAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const id = str(form, "id");
  try {
    await anonymiseCustomer(actor, id, str(form, "reason"));
  } catch (err) {
    if (isDomainError(err) && err.code === "step_up_required") redirect(`/zespol/potwierdz?next=${encodeURIComponent(`/klienci/${id}`)}`);
    return formError(err);
  }
  redirect(dynamicRoute(`/klienci/${id}?anonimizacja=1`));
}

/** "Przypisz auto po VIN" (admin, 2FA again, reason optional): the car moves to this customer with its history. */
export async function transferVehicleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const id = str(form, "id");
  let vehicleId: string;
  try {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DomainError("not_found");
    ({ vehicleId } = await transferVehicle(actor, id, { vin: str(form, "vin"), reason: str(form, "reason") || null }));
  } catch (err) {
    if (isDomainError(err) && err.code === "step_up_required") redirect(`/zespol/potwierdz?next=${encodeURIComponent(`/klienci/${id}`)}`);
    return formError(err);
  }
  redirect(dynamicRoute(`/pojazdy/${vehicleId}`));
}

export async function addVehicleAction(_prev: FormState, form: FormData): Promise<FormState> {
  // Adding a car is "Zakładanie klientów i aut" (customers.create); the service checks it too.
  const actor = await requireCapability("customers.create");
  let vehicleId: string;
  try {
    ({ vehicle: { id: vehicleId } } = await createVehicle(actor, str(form, "id"), readVehicleInput(form)));
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/pojazdy/${vehicleId}`));
}
