"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { dynamicRoute, requireCustomer } from "@/server/auth/next";
import { acceptProposedDate, askForNewDate, cancelConfirmedDate } from "@/server/requests/service";
import { formError, str, type FormState } from "@/server/actions";

/** "Odwołaj" on a date confirmed on the customer's request (up to the change deadline). */
export async function cancelDateAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    await cancelConfirmedDate(actor, str(form, "id"));
    revalidatePath("/terminy");
    const t = await getTranslations("customer.appointments");
    return { ok: true, message: t("cancelledOk") };
  } catch (err) {
    return formError(err);
  }
}

/** "Pasuje mi" on a date the workshop proposed instead of the customer's days. */
export async function acceptProposedDateAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    await acceptProposedDate(actor, str(form, "id"));
    revalidatePath("/terminy");
    const t = await getTranslations("customer.appointments");
    return { ok: true, message: t("proposedAcceptedOk") };
  } catch (err) {
    return formError(err);
  }
}

/** "Poproś o inny termin": up to 3 days with an hour or none, and a note; the confirmed date is released. */
export async function askNewDateAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  const id = str(form, "id");
  try {
    const slots = [0, 1, 2].map((i) => ({ date: str(form, `slot${i}`), time: str(form, `time${i}`) || null }));
    await askForNewDate(actor, id, { slots: slots.filter((s) => s.date), note: str(form, "note") || null });
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/terminy?prosba=${id}`));
}
