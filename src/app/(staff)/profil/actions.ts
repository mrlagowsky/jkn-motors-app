"use server";

import { getTranslations } from "next-intl/server";
import { requireStaff } from "@/server/auth/next";
import { changeOwnPassword } from "@/server/staff/service";
import { formError, str, type FormState } from "@/server/actions";

export async function changePasswordAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  try {
    await changeOwnPassword(actor, { current: str(form, "current"), password: str(form, "password"), confirm: str(form, "confirm") });
  } catch (err) {
    return formError(err);
  }
  const t = await getTranslations("staff.profile.password");
  return { ok: true, message: t("changed") };
}
