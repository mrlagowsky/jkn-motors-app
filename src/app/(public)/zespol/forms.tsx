"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import type { FormState } from "@/server/actions";
import { acceptInviteAction, staffEnrollAction, staffPasswordAction, staffTotpAction, stepUpAction } from "./actions";

export function StaffPasswordForm({ next }: { next: string }) {
  const t = useTranslations("auth.staff");
  const [state, action] = useActionState<FormState, FormData>(staffPasswordAction, {});
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <input type="hidden" name="next" value={next} />
      <Field
        id="email"
        name="email"
        type="email"
        label={t("email")}
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        required
        defaultValue={state.data?.email}
      />
      <Field id="password" name="password" type="password" label={t("password")} autoComplete="current-password" required />
      <SubmitButton>{t("submit")}</SubmitButton>
    </form>
  );
}

function CodeField({ label }: { label: string }) {
  return (
    <Field
      id="code"
      name="code"
      label={label}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      maxLength={7}
      required
      autoFocus
      className="[&_input]:text-center [&_input]:text-2xl [&_input]:tracking-[0.4em]"
    />
  );
}

export function TotpForm({ next, mode }: { next: string; mode: "verify" | "enroll" | "stepUp" }) {
  const t = useTranslations(mode === "enroll" ? "auth.enroll" : mode === "stepUp" ? "auth.stepUp" : "auth.totp");
  const tt = useTranslations("auth.totp");
  const actionFn = mode === "enroll" ? staffEnrollAction : mode === "stepUp" ? stepUpAction : staffTotpAction;
  const [state, action] = useActionState<FormState, FormData>(actionFn, {});
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <input type="hidden" name="next" value={next} />
      <CodeField label={mode === "enroll" ? t("codeLabel") : tt("codeLabel")} />
      <SubmitButton>{t("submit")}</SubmitButton>
    </form>
  );
}

export function AcceptInviteForm({ token }: { token: string }) {
  const t = useTranslations("auth.invite");
  const [state, action] = useActionState<FormState, FormData>(acceptInviteAction, {});
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <input type="hidden" name="token" value={token} />
      <Field
        id="password"
        name="password"
        type="password"
        label={t("password")}
        autoComplete="new-password"
        minLength={12}
        required
        error={state.fieldErrors?.password}
      />
      <Field
        id="confirm"
        name="confirm"
        type="password"
        label={t("confirm")}
        autoComplete="new-password"
        required
        error={state.fieldErrors?.confirm}
      />
      <SubmitButton>{t("submit")}</SubmitButton>
    </form>
  );
}
