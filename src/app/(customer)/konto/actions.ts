"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { auditContext } from "@/server/authz/actor";
import { requireCustomer } from "@/server/auth/next";
import { CUSTOMER_TOGGLES, recordConsents, type CustomerToggle } from "@/server/consents/service";
import { db } from "@/server/db/client";
import { bool, formError, type FormState } from "@/server/actions";

/** Consents are switched only by the customer, on their own device (spec §2). */
export async function updateConsentsAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    const changes = Object.fromEntries(CUSTOMER_TOGGLES.map((c) => [c, bool(form, c)])) as Record<CustomerToggle, boolean>;
    await db.transaction((tx) => recordConsents(tx, actor.user.id, changes, { method: "app" }, auditContext(actor)));
    revalidatePath("/konto");
    const t = await getTranslations("customer.account");
    return { ok: true, message: t("consentsSaved") };
  } catch (err) {
    return formError(err);
  }
}
