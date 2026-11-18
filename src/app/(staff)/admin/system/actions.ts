"use server";

import { getTranslations } from "next-intl/server";
import { formError, str, type FormState } from "@/server/actions";
import { requireAdmin } from "@/server/auth/next";
import { sendTestMessage } from "@/server/messaging/test-send";
import { requestBackup } from "@/server/system/status";

/** "Wyślij testowy SMS / e-mail": straight through the provider to the admin's own phone or address. */
export async function sendTestAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const channel = str(form, "channel") === "email" ? "email" : "sms";
  try {
    const result = await sendTestMessage(actor, channel);
    const t = await getTranslations("admin.system");
    if (result.ok) return { ok: true, message: t("testSent", { to: result.to ?? "" }) };
    if (!result.to) return { ok: false, error: t(channel === "sms" ? "testNoPhone" : "testNoEmail") };
    return { ok: false, error: t("testFailed", { error: result.error ?? "" }) };
  } catch (err) {
    return formError(err);
  }
}

/** "Zrób kopię teraz": the worker makes the backup; the page shows it when done. */
export async function backupNowAction(_prev: FormState, _form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    const queued = await requestBackup(actor);
    const t = await getTranslations("admin.system");
    return { ok: true, message: t(queued ? "backupQueued" : "backupAlready") };
  } catch (err) {
    return formError(err);
  }
}
