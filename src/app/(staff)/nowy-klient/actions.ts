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
  try {
    const result = await createCustomerWithVehicle(actor, {
      customer: readCustomerInput(form),
      vehicle: bool(form, "skip_vehicle") ? null : readVehicleInput(form),
      consents: str(form, "consents_given") === "1" ? readConsents(form) : null,
    });
    const t = await getTranslations("staff.newCustomer");
    return {
      ok: true,
      message:
        result.invite.channel === "email"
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
