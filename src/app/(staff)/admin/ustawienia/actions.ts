"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { auditContext } from "@/server/authz/actor";
import { requireAdmin } from "@/server/auth/next";
import { getSettings, SettingsValidationError, updateSettings } from "@/server/settings/service";
import { formError, str, type FormState } from "@/server/actions";
import { isSectionKey, labelKey, readSettingsField, SECTION_FIELDS, setPath } from "./fields";

export async function saveSettingsAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const section = str(form, "_section");
  if (!isSectionKey(section)) return { ok: false };
  const t = await getTranslations("admin.settings");
  const tf = await getTranslations("settingsFields");
  const te = await getTranslations("errors");
  const label = (path: string) => {
    const key = `${section}.${labelKey(path)}`;
    return tf.has(key) ? tf(key as "business.name") : path;
  };

  const value = structuredClone(await getSettings(section)) as Record<string, unknown>;
  const fieldErrors: Record<string, string> = {};
  for (const def of SECTION_FIELDS[section]) {
    const read = readSettingsField(def, form);
    if (read.ok) setPath(value, def.path, read.value);
    else fieldErrors[def.path] = te(read.code);
  }
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, error: t("invalid", { fields: Object.keys(fieldErrors).map(label).join(", ") }), fieldErrors };
  }

  try {
    await updateSettings(section, value, auditContext(actor));
  } catch (err) {
    if (err instanceof SettingsValidationError) {
      const paths = [...new Set(err.issues.map((i) => i.path))];
      return {
        ok: false,
        error: t("invalid", { fields: paths.map(label).join(", ") }),
        fieldErrors: Object.fromEntries(paths.map((p) => [p, te("invalid")])),
      };
    }
    return formError(err);
  }
  revalidatePath("/admin/ustawienia");
  return { ok: true, message: t("saved", { section: tf(`${section}._title` as "business._title") }) };
}
