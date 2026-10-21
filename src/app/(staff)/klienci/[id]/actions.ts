"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { formatPhone } from "@/lib/identity";
import { dynamicRoute, requireStaff } from "@/server/auth/next";
import { recordConsentsOnStaffDevice, resendInvite, setVip, updateCustomer } from "@/server/customers/service";
import { readConsents, readCustomerInput, readVehicleInput } from "@/server/form-input";
import { sendCustomSms } from "@/server/messaging/custom-sms";
import { createVehicle } from "@/server/vehicles/service";
import { bool, formError, str, type FormState } from "@/server/actions";

export async function setVipAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  try {
    await setVip(actor, str(form, "id"), bool(form, "vip"), str(form, "vipNote") || null);
    return { ok: true };
  } catch (err) {
    return formError(err);
  }
}

export async function resendInviteAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  try {
    const r = await resendInvite(actor, str(form, "id"));
    const t = await getTranslations("customerCard");
    return { ok: true, message: t("inviteResent", { to: r.channel === "sms" ? formatPhone(r.to) : r.to }) };
  } catch (err) {
    return formError(err);
  }
}

export async function updateCustomerAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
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
  const actor = await requireStaff();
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
  const actor = await requireStaff();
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

export async function addVehicleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  let vehicleId: string;
  try {
    ({ vehicle: { id: vehicleId } } = await createVehicle(actor, str(form, "id"), readVehicleInput(form)));
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/pojazdy/${vehicleId}`));
}
