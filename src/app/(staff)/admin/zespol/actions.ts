"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import {
  deactivateEmployee,
  inviteEmployee,
  reactivateEmployee,
  resendStaffInvite,
  resetEmployee2fa,
  revokeEmployeeSessions,
  updateEmployee,
} from "@/server/staff/service";
import { formError, str, type FormState } from "@/server/actions";

function readCaps(form: FormData) {
  return form.getAll("capabilities").filter((v): v is string => typeof v === "string");
}

function role(form: FormData) {
  return str(form, "role") === "admin" ? "admin" : "employee";
}

/** Sensitive actions bounce through /zespol/potwierdz when 2FA is not fresh. */
function stepUpRedirect(err: unknown, back: string) {
  if (isDomainError(err) && err.code === "step_up_required") {
    redirect(`/zespol/potwierdz?next=${encodeURIComponent(back)}`);
  }
}

export async function inviteEmployeeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const input = {
    firstName: str(form, "firstName"),
    lastName: str(form, "lastName"),
    email: str(form, "email"),
    phone: str(form, "phone") || null,
    role: role(form) as "admin" | "employee",
    capabilities: readCaps(form),
  };
  let userId: string;
  try {
    ({ userId } = await inviteEmployee(actor, input));
  } catch (err) {
    stepUpRedirect(err, "/admin/zespol/nowy");
    return { ...(await formError(err)), data: { ...input, phone: input.phone ?? "", capabilities: input.capabilities.join(",") } };
  }
  revalidatePath("/admin/zespol");
  redirect(`/admin/zespol/${userId}?done=invited`);
}

export async function updateEmployeeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const id = str(form, "id");
  try {
    await updateEmployee(actor, id, {
      firstName: str(form, "firstName"),
      lastName: str(form, "lastName"),
      phone: str(form, "phone") || null,
      role: role(form) as "admin" | "employee",
      capabilities: readCaps(form),
    });
  } catch (err) {
    stepUpRedirect(err, `/admin/zespol/${id}`);
    return formError(err);
  }
  revalidatePath(`/admin/zespol/${id}`);
  const t = await getTranslations("admin.team.done");
  return { ok: true, message: t("updated") };
}

const ACCOUNT_ACTIONS = {
  deactivate: deactivateEmployee,
  reactivate: reactivateEmployee,
  reset2fa: resetEmployee2fa,
  resent: resendStaffInvite,
  revoked: revokeEmployeeSessions,
} as const;

export async function accountAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const id = str(form, "id");
  const op = str(form, "op") as keyof typeof ACCOUNT_ACTIONS;
  const fn = ACCOUNT_ACTIONS[op];
  if (!fn) return { ok: false };
  try {
    await fn(actor, id);
  } catch (err) {
    stepUpRedirect(err, `/admin/zespol/${id}`);
    return formError(err);
  }
  revalidatePath(`/admin/zespol/${id}`);
  revalidatePath("/admin/zespol");
  const t = await getTranslations("admin.team.done");
  const key = op === "deactivate" ? "deactivated" : op === "reactivate" ? "reactivated" : op;
  return { ok: true, message: t(key) };
}
