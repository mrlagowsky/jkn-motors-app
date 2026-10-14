"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { requestCustomerSignIn, signInWithMagicLink, verifyCustomerCode } from "@/server/auth/customer-flows";
import {
  CHALLENGE_COOKIE,
  clearFlowCookie,
  dynamicRoute,
  getRequestMeta,
  readFlowCookie,
  safeNext,
  setFlowCookie,
  setSessionCookie,
} from "@/server/auth/next";
import { getSettings } from "@/server/settings/service";
import { str, type FormState } from "@/server/actions";

export async function requestCodeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("auth.signIn");
  const identifier = str(form, "identifier");
  const result = await requestCustomerSignIn(identifier, await getRequestMeta());
  if (!result.ok) {
    return {
      ok: false,
      fieldErrors: result.reason === "invalid_identifier" ? { identifier: t("invalidIdentifier") } : undefined,
      error: result.reason === "rate_limited" ? t("rateLimited") : undefined,
      data: { identifier },
    };
  }
  const auth = await getSettings("auth");
  await setFlowCookie(CHALLENGE_COOKIE, `${result.channel}:${result.challengeId}`, auth.codeMinutes);
  const next = safeNext(str(form, "next"), "");
  redirect(dynamicRoute(`/logowanie/kod${next ? `?next=${encodeURIComponent(next)}` : ""}`));
}

export async function verifyCodeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("auth.code");
  const cookie = await readFlowCookie(CHALLENGE_COOKIE);
  const challengeId = cookie?.split(":")[1];
  if (!challengeId) return { ok: false, error: t("noChallenge") };
  const result = await verifyCustomerCode(challengeId, str(form, "code"), await getRequestMeta());
  if (!result.ok) return { ok: false, error: t(`errors.${result.reason}`) };
  await clearFlowCookie(CHALLENGE_COOKIE);
  await setSessionCookie(result.sessionToken, result.expiresAt);
  redirect(result.needsActivation ? "/aktywacja/dokoncz" : safeNext(str(form, "next"), "/garaz"));
}

export async function magicLinkAction(_prev: FormState, form: FormData): Promise<FormState> {
  const t = await getTranslations("auth.magic");
  const result = await signInWithMagicLink(str(form, "token"), await getRequestMeta());
  if (!result.ok) return { ok: false, error: t("invalid") };
  await clearFlowCookie(CHALLENGE_COOKIE);
  await setSessionCookie(result.sessionToken, result.expiresAt);
  redirect(result.needsActivation ? "/aktywacja/dokoncz" : "/garaz");
}
