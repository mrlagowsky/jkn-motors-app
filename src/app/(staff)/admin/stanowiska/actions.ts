"use server";

import { getTranslations } from "next-intl/server";
import { requireAdmin } from "@/server/auth/next";
import { saveBay } from "@/server/booking/service";
import { intOrNull } from "@/server/form-input";
import { bool, formError, str, type FormState } from "@/server/actions";

export async function saveBayAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await saveBay(actor, {
      id: str(form, "id") || null,
      name: str(form, "name"),
      type: str(form, "type"),
      active: bool(form, "active"),
      sortOrder: intOrNull(str(form, "sortOrder")) ?? 0,
    });
    const t = await getTranslations("booking");
    return { ok: true, message: t("baySaved") };
  } catch (err) {
    return formError(err);
  }
}
