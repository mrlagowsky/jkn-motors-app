"use server";

import { getTranslations } from "next-intl/server";
import { requireCustomer } from "@/server/auth/next";
import { intOrNull } from "@/server/form-input";
import { customerSetNickname, customerUpdateMileage } from "@/server/vehicles/service";
import { validationError } from "@/server/errors";
import { formError, str, type FormState } from "@/server/actions";

/** "Aktualizuj przebieg" (spec §8). Ownership is checked against the session in the service. */
export async function updateMileageAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    const km = intOrNull(str(form, "mileage"));
    if (km == null || Number.isNaN(km)) throw validationError([{ field: "mileage", code: "invalid_mileage" }]);
    await customerUpdateMileage(actor, str(form, "vehicleId"), km);
    const t = await getTranslations("car");
    return { ok: true, message: t("mileageSaved") };
  } catch (err) {
    return formError(err);
  }
}

export async function setNicknameAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    await customerSetNickname(actor, str(form, "vehicleId"), str(form, "nickname"));
    return { ok: true };
  } catch (err) {
    return formError(err);
  }
}
