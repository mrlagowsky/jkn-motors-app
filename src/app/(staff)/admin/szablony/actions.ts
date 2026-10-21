"use server";

import { redirect } from "next/navigation";
import { dynamicRoute, requireAdmin } from "@/server/auth/next";
import { resetTemplate, updateTemplate } from "@/server/messaging/template-admin";
import { bool, formError, str, type FormState } from "@/server/actions";

export async function saveTemplateAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await updateTemplate(actor, str(form, "id"), { subject: str(form, "subject") || null, bodyPl: str(form, "bodyPl"), active: bool(form, "active") });
  } catch (err) {
    return formError(err);
  }
  redirect("/admin/szablony");
}

export async function resetTemplateAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const id = str(form, "id");
  try {
    await resetTemplate(actor, id);
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/admin/szablony/${id}`));
}
