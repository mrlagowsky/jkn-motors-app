"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { auditContext } from "@/server/authz/actor";
import { requireAdmin } from "@/server/auth/next";
import { getSettings, SettingsValidationError, updateSettings } from "@/server/settings/service";
import { bool, formError, str, type FormState } from "@/server/actions";
import { labelKey, SECTION_FIELDS, setPath, type SectionKey } from "./fields";

function parseMoney(raw: string): number {
  const v = raw.replace(/\s/g, "").replace(",", ".");
  return Math.round(Number.parseFloat(v) * 100);
}

export async function saveSettingsAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const section = str(form, "_section") as SectionKey;
  const defs = SECTION_FIELDS[section];
  if (!defs) return { ok: false };
  const t = await getTranslations("admin.settings");
  const tf = await getTranslations("settingsFields");

  const value = structuredClone(await getSettings(section)) as Record<string, unknown>;
  for (const def of defs) {
    const raw = str(form, def.path).trim();
    let v: unknown;
    switch (def.type) {
      case "text":
      case "textarea":
      case "time":
      case "monthDay":
        v = raw === "" && def.nullable ? null : raw;
        break;
      case "int":
      case "percent":
        v = raw === "" ? (def.nullable ? null : Number.NaN) : Number(raw.replace(",", "."));
        break;
      case "money":
        v = raw === "" ? (def.nullable ? null : Number.NaN) : parseMoney(raw);
        break;
      case "bool":
        v = bool(form, def.path);
        break;
      case "lines":
        v = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        break;
      case "weekdays":
        v = form.getAll(def.path).map(Number).filter((n) => n >= 1 && n <= 7).sort();
        break;
      case "statuses":
        v = form.getAll(def.path).filter((s): s is string => typeof s === "string");
        break;
    }
    setPath(value, def.path, v);
  }

  try {
    await updateSettings(section, value, auditContext(actor));
  } catch (err) {
    if (err instanceof SettingsValidationError) {
      const fields = err.issues.map((i) => tf(`${section}.${labelKey(i.path)}` as "business.name")).join(", ");
      return { ok: false, error: t("invalid", { fields }) };
    }
    return formError(err);
  }
  revalidatePath("/admin/ustawienia");
  return { ok: true, message: t("saved", { section: tf(`${section}._title` as "business._title") }) };
}
