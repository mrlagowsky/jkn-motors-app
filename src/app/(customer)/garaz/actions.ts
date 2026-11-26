"use server";

import { getTranslations } from "next-intl/server";
import { requireCustomer } from "@/server/auth/next";
import { mileageOrNull } from "@/server/form-input";
import { decideQuote } from "@/server/quotes/service";
import { customerSetNickname, customerUpdateMileage } from "@/server/vehicles/service";
import { validationError } from "@/server/errors";
import { formError, str, type FormState } from "@/server/actions";

/** "Aktualizuj przebieg" (spec §8). Ownership is checked against the session in the service. */
export async function updateMileageAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    // "152 000", "152.000" and "152000" are the same reading; the service refuses one below the last.
    const km = mileageOrNull(str(form, "mileage"));
    if (km == null || Number.isNaN(km)) throw validationError([{ field: "mileage", code: "invalid_mileage" }]);
    await customerUpdateMileage(actor, str(form, "vehicleId"), km, str(form, "unit") === "mi" ? "mi" : "km");
    const t = await getTranslations("car");
    return { ok: true, message: t("mileageSaved") };
  } catch (err) {
    return formError(err);
  }
}

/** "Akceptuję" / "Odrzucam" on a quote (US-C06/C07). The service checks it is this customer's visit. */
export async function decideQuoteAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    await decideQuote(actor, str(form, "quoteId"), { accept: str(form, "decision") === "accept", note: str(form, "note") || null });
    const t = await getTranslations("quotes");
    return { ok: true, message: t("c_decided") };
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
