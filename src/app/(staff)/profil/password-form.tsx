"use client";

import { useTranslations } from "next-intl";
import { Eyebrow } from "@/components/brand/speed-lines";
import { SubmitButton } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { changePasswordAction } from "./actions";

/** Profil → Zmień hasło: the current password, then the new one twice. */
export function PasswordForm({ email }: { email: string }) {
  const t = useTranslations("staff.profile.password");
  const { state, formProps } = useServerForm(changePasswordAction);
  return (
    <ServerForm form={formProps} fieldErrors={state.fieldErrors} className="space-y-5">
      <div className="space-y-2">
        <Eyebrow>{t("title")}</Eyebrow>
        <p className="text-muted">{t("lead")}</p>
      </div>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {state.ok && state.message && <Notice tone="success">{state.message}</Notice>}
      {/* Lets password managers file the new password under the right account. */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <Field id="current" name="current" type="password" label={t("current")} autoComplete="current-password" required />
      <Field id="password" name="password" type="password" label={t("new")} autoComplete="new-password" minLength={12} required />
      <Field id="confirm" name="confirm" type="password" label={t("confirm")} autoComplete="new-password" required />
      <SubmitButton>{t("submit")}</SubmitButton>
    </ServerForm>
  );
}
