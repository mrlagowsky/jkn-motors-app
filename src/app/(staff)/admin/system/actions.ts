"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { bool, formError, str, type FormState } from "@/server/actions";
import { requireAdmin } from "@/server/auth/next";
import { isDomainError, type FieldIssue } from "@/server/errors";
import { sendTestMessage } from "@/server/messaging/test-send";
import { saveBackupConfig, type BackupConfigInput } from "@/server/system/backup-config";
import { requestAppRestart, requestBackup } from "@/server/system/status";

/** Sensitive actions bounce through /zespol/potwierdz when 2FA is not fresh (as in Zespół). */
function stepUpRedirect(err: unknown, back: string) {
  if (isDomainError(err) && err.code === "step_up_required") {
    redirect(`/zespol/potwierdz?next=${encodeURIComponent(back)}`);
  }
}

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

/** A whole number typed in a field, or NaN (the service reports it as out of range). */
function wholeNumber(form: FormData, key: string): number {
  const v = str(form, key).trim();
  return /^\d{1,6}$/.test(v) ? Number(v) : Number.NaN;
}

function readBackupConfigForm(form: FormData): BackupConfigInput {
  return {
    dir: str(form, "dir"),
    keep: wholeNumber(form, "keep"),
    dailyAt: bool(form, "auto") ? str(form, "dailyAt").trim() : "off",
    mirrorDir: str(form, "mirrorDir").trim() || null,
    mirrorKeep: wholeNumber(form, "mirrorKeep"),
  };
}

/** Kopie zapasowe → "Zapisz ustawienia" (admin, 2FA again when not fresh). */
export async function saveBackupConfigAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const t = await getTranslations("admin.system.kopie");
  try {
    await saveBackupConfig(actor, readBackupConfigForm(form));
  } catch (err) {
    stepUpRedirect(err, "/admin/system/kopie#ustawienia");
    if (isDomainError(err) && err.code === "validation") {
      const issues = (err.details?.issues as FieldIssue[] | undefined) ?? [];
      const message = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}` as "errors.required") : t("invalid"));
      return { ok: false, error: t("invalid"), fieldErrors: Object.fromEntries(issues.map((i) => [i.field, message(i.code)])) };
    }
    return formError(err);
  }
  revalidatePath("/admin/system", "layout");
  return { ok: true, message: t("saved") };
}

/** "Tak, uruchom ponownie": the supervisor restarts the web app and the worker. */
export async function restartAppAction(_prev: FormState, _form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await requestAppRestart(actor);
  } catch (err) {
    stepUpRedirect(err, "/admin/system/uruchom-ponownie");
    if (isDomainError(err) && err.code === "invalid_state") {
      const t = await getTranslations("admin.system.server");
      return { ok: false, error: t("notRunning") };
    }
    return formError(err);
  }
  const t = await getTranslations("admin.system.restart");
  return { ok: true, message: t("requested") };
}
