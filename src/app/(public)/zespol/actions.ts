"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import {
  acceptStaffInvite,
  staffEnrollFinish,
  staffPasswordStep,
  staffStepUp,
  staffVerifyTotp,
} from "@/server/auth/staff-flows";
import {
  clearFlowCookie,
  clearSessionCookie,
  dynamicRoute,
  getRequestMeta,
  MFA_COOKIE,
  readFlowCookie,
  requireStaff,
  safeNext,
  setFlowCookie,
  setSessionCookie,
} from "@/server/auth/next";
import { str, type FormState } from "@/server/actions";

const PENDING_MINUTES = 10;

export async function staffPasswordAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("auth.staff");
  const email = str(form, "email");
  const result = await staffPasswordStep(email, str(form, "password"), await getRequestMeta());
  if (!result.ok) {
    return { ok: false, error: result.reason === "rate_limited" ? t("rateLimited") : t("invalid"), data: { email } };
  }
  await setFlowCookie(MFA_COOKIE, result.pendingToken, PENDING_MINUTES);
  const next = safeNext(str(form, "next"), "");
  const q = next ? `?next=${encodeURIComponent(next)}` : "";
  redirect(dynamicRoute(result.next === "enroll" ? `/zespol/2fa/konfiguracja${q}` : `/zespol/2fa${q}`));
}

async function finish(result: Awaited<ReturnType<typeof staffVerifyTotp>>, next: string): Promise<FormState> {
  const t = await getTranslations("auth.totp");
  if (!result.ok) return { ok: false, error: t(result.reason) };
  await clearFlowCookie(MFA_COOKIE);
  await setSessionCookie(result.sessionToken, result.expiresAt);
  // "/" routes by homeFor: the workshop view lands on /zadania, the office on /szukaj.
  redirect(safeNext(next, "/"));
}

export async function staffTotpAction(_prev: FormState, form: FormData): Promise<FormState> {
  const pending = await readFlowCookie(MFA_COOKIE);
  if (!pending) return finish({ ok: false, reason: "expired" }, "");
  return finish(await staffVerifyTotp(pending, str(form, "code"), await getRequestMeta()), str(form, "next"));
}

export async function staffEnrollAction(_prev: FormState, form: FormData): Promise<FormState> {
  const pending = await readFlowCookie(MFA_COOKIE);
  if (!pending) return finish({ ok: false, reason: "expired" }, "");
  return finish(await staffEnrollFinish(pending, str(form, "code"), await getRequestMeta()), str(form, "next"));
}

export async function acceptInviteAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("auth.invite");
  const result = await acceptStaffInvite(
    str(form, "token"),
    str(form, "password"),
    str(form, "confirm"),
    await getRequestMeta(),
  );
  if (!result.ok) {
    const field = ["too_short", "too_long", "breached"].includes(result.reason)
      ? "password"
      : result.reason === "mismatch"
        ? "confirm"
        : null;
    const message = t(`errors.${result.reason}`);
    return field ? { ok: false, fieldErrors: { [field]: message } } : { ok: false, error: message };
  }
  await setFlowCookie(MFA_COOKIE, result.pendingToken, PENDING_MINUTES);
  redirect("/zespol/2fa/konfiguracja");
}

export async function stepUpAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const t = await getTranslations("auth.stepUp");
  const result = await staffStepUp(actor.sessionId, actor.user.id, str(form, "code"), await getRequestMeta());
  if (result === "locked") {
    // The session is revoked on the server; drop the cookie too.
    await clearSessionCookie();
    return { ok: false, error: t("locked") };
  }
  if (result !== true) return { ok: false, error: t("invalid") };
  redirect(safeNext(str(form, "next"), "/"));
}
