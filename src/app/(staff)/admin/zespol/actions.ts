"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { requireAdmin } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import {
  deactivateEmployee,
  inviteEmployee,
  reactivateEmployee,
  resendStaffInvite,
  resetEmployee2fa,
  resetStaffAccess,
  revokeEmployeeSessions,
  updateEmployee,
  type StaffInviteLink,
} from "@/server/staff/service";
import { formError, str, type FormState } from "@/server/actions";
import type { InviteLinkView, TeamFormState } from "./invite-link";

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

/** The link for the admin's screen: as text, and as a QR code for the employee's phone camera. */
async function inviteView(invite: StaffInviteLink): Promise<InviteLinkView> {
  const qr = await QRCode.toDataURL(invite.url, { margin: 1, width: 240, color: { dark: "#111111", light: "#FFFFFF" } });
  return {
    userId: invite.userId,
    name: invite.name,
    email: invite.email,
    url: invite.url,
    qr,
    expiresAt: invite.expiresAt.toISOString(),
    emailSent: invite.emailSent,
  };
}

export async function inviteEmployeeAction(_prev: TeamFormState, form: FormData): Promise<TeamFormState> {
  const actor = await requireAdmin();
  const input = {
    firstName: str(form, "firstName"),
    lastName: str(form, "lastName"),
    email: str(form, "email"),
    phone: str(form, "phone") || null,
    role: role(form) as "admin" | "employee",
    capabilities: readCaps(form),
  };
  let invite: StaffInviteLink;
  try {
    ({ invite } = await inviteEmployee(actor, input));
  } catch (err) {
    stepUpRedirect(err, "/admin/zespol/nowy");
    return { ...(await formError(err)), data: { ...input, phone: input.phone ?? "", capabilities: input.capabilities.join(",") } };
  }
  revalidatePath("/admin/zespol");
  // Shown once on this screen: the link travels in the action state, never in a URL.
  return { ok: true, invite: await inviteView(invite) };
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
  revoked: revokeEmployeeSessions,
} as const;

/** Account actions that hand out a new invite link (the old one stops working). */
const LINK_ACTIONS = {
  resent: resendStaffInvite,
  reset: resetStaffAccess,
} as const;

const DONE_KEYS = {
  deactivate: "deactivated",
  reactivate: "reactivated",
  reset2fa: "reset2fa",
  revoked: "revoked",
  resent: "resent",
  reset: "reset",
} as const;

export async function accountAction(_prev: TeamFormState, form: FormData): Promise<TeamFormState> {
  const actor = await requireAdmin();
  const id = str(form, "id");
  const op = str(form, "op");
  let invite: StaffInviteLink | null = null;
  try {
    if (Object.hasOwn(LINK_ACTIONS, op)) invite = await LINK_ACTIONS[op as keyof typeof LINK_ACTIONS](actor, id);
    else if (Object.hasOwn(ACCOUNT_ACTIONS, op)) await ACCOUNT_ACTIONS[op as keyof typeof ACCOUNT_ACTIONS](actor, id);
    else return { ok: false };
  } catch (err) {
    stepUpRedirect(err, `/admin/zespol/${id}`);
    return formError(err);
  }
  revalidatePath(`/admin/zespol/${id}`);
  revalidatePath("/admin/zespol");
  const t = await getTranslations("admin.team.done");
  const message = t(DONE_KEYS[op as keyof typeof DONE_KEYS]);
  return invite ? { ok: true, message, invite: await inviteView(invite) } : { ok: true, message };
}
