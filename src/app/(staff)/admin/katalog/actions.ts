"use server";

import { redirect } from "next/navigation";
import { requireAdmin } from "@/server/auth/next";
import { saveServiceAction, setServiceActionActive, type ServiceActionInput } from "@/server/catalog/service";
import { intOrNull } from "@/server/form-input";
import { bool, formError, str, type FormState } from "@/server/actions";

function readAction(form: FormData): ServiceActionInput {
  return {
    namePl: str(form, "namePl"),
    categoryId: str(form, "categoryId"),
    defaultKind: str(form, "defaultKind") as ServiceActionInput["defaultKind"],
    intervalMonths: intOrNull(str(form, "intervalMonths")),
    intervalKm: intOrNull(str(form, "intervalKm")),
    seasonStart: str(form, "seasonStart") || null,
    seasonEnd: str(form, "seasonEnd") || null,
    requiresTorque: bool(form, "requiresTorque"),
    quickAdd: bool(form, "quickAdd"),
    reminderTemplateKey: str(form, "reminderTemplateKey") || null,
    whyItMattersPl: str(form, "whyItMattersPl") || null,
    notePl: str(form, "notePl") || null,
  };
}

export async function saveServiceActionAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await saveServiceAction(actor, str(form, "id") || null, readAction(form));
  } catch (err) {
    return formError(err);
  }
  redirect("/admin/katalog");
}

export async function setActiveAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await setServiceActionActive(actor, str(form, "id"), str(form, "active") === "1");
  } catch (err) {
    return formError(err);
  }
  redirect("/admin/katalog");
}
