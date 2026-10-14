"use server";

import { getTranslations } from "next-intl/server";
import { formatPhone } from "@/lib/identity";
import { requireCapability } from "@/server/auth/next";
import { createCustomer } from "@/server/customers/service";
import { formError, str, type FormState } from "@/server/actions";

export async function createCustomerAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCapability("customers.create");
  const input = {
    firstName: str(form, "firstName"),
    lastName: str(form, "lastName"),
    phone: str(form, "phone"),
    email: str(form, "email") || null,
    type: (str(form, "type") === "company" ? "company" : "private") as "company" | "private",
    companyName: str(form, "companyName") || null,
    nip: str(form, "nip") || null,
    preferredChannel: (["sms", "email", "phone"].includes(str(form, "preferredChannel"))
      ? str(form, "preferredChannel")
      : null) as "sms" | "email" | "phone" | null,
    staffNotes: str(form, "staffNotes") || null,
  };
  try {
    const { invite } = await createCustomer(actor, input);
    const t = await getTranslations("staff.newCustomer");
    return {
      ok: true,
      message:
        invite.channel === "email" ? t("doneEmail", { to: invite.to }) : t("doneSms", { to: formatPhone(invite.to) }),
    };
  } catch (err) {
    const state = await formError(err);
    return { ...state, data: Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v ?? ""])) };
  }
}
