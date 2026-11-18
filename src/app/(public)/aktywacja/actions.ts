"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { readConsentChoices } from "@/lib/consents";
import { completeActivation, completeActivationSignedIn } from "@/server/auth/customer-flows";
import { getRequestMeta, requireCustomer, setSessionCookie } from "@/server/auth/next";
import { str, type FormState } from "@/server/actions";

function readInput(form: FormData) {
  return {
    firstName: str(form, "firstName"),
    lastName: str(form, "lastName"),
    // Only the toggles the form showed; anything else stays as it is.
    consents: readConsentChoices(form),
  };
}

export async function activateAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("activation");
  const input = readInput(form);
  if (!input.firstName.trim()) {
    const e = await getTranslations("errors");
    return { ok: false, fieldErrors: { firstName: e("required") } };
  }
  const result = await completeActivation(str(form, "token"), input, await getRequestMeta());
  if (!result.ok) return { ok: false, error: t(`errors.${result.reason}`) };
  await setSessionCookie(result.sessionToken, result.expiresAt);
  redirect("/witaj");
}

export async function finishActivationAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  const input = readInput(form);
  if (!input.firstName.trim()) {
    const e = await getTranslations("errors");
    return { ok: false, fieldErrors: { firstName: e("required") } };
  }
  await completeActivationSignedIn(actor.user.id, input, await getRequestMeta());
  redirect("/witaj");
}
