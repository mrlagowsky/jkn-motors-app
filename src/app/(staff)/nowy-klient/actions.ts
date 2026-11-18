"use server";

import { getTranslations } from "next-intl/server";
import { formatPhone } from "@/lib/identity";
import { requireCapability } from "@/server/auth/next";
import { createCustomerWithVehicle } from "@/server/customers/service";
import { readConsents, readCustomerInput, readVehicleInput } from "@/server/form-input";
import { bool, formError, str, type FormState } from "@/server/actions";

/** Customer + first car + consents (if the customer confirmed them) + invite, in one go. */
export async function createCustomerFlowAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCapability("customers.create");
  // Saved only from the consents step: "Potwierdzam" (1) or "Klient zdecyduje przy aktywacji" (0).
  // Anything else (e.g. a form sent with Enter from an earlier step) goes back to that step.
  const decision = str(form, "consents_given");
  if (decision !== "1" && decision !== "0") {
    const t = await getTranslations("newCustomer");
    return { ok: false, fieldErrors: { consents: t("consentsStepRequired") } };
  }
  try {
    const result = await createCustomerWithVehicle(actor, {
      customer: readCustomerInput(form),
      vehicle: bool(form, "skip_vehicle") ? null : readVehicleInput(form),
      consents: decision === "1" ? readConsents(form) : null,
    });
    const t = await getTranslations("staff.newCustomer");
    return {
      ok: true,
      message: !result.invite.channel
        ? t("doneNotSent")
        : result.invite.channel === "email"
          ? t("doneEmail", { to: result.invite.to })
          : t("doneSms", { to: formatPhone(result.invite.to) }),
      data: {
        customerId: result.userId,
        vehicleId: result.vehicleId ?? "",
        vinWarning: result.vinWarning ?? "",
      },
    };
  } catch (err) {
    return formError(err);
  }
}
