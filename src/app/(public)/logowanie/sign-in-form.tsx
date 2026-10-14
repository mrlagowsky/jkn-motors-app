"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import type { FormState } from "@/server/actions";
import { requestCodeAction } from "./actions";

export function SignInForm({ next }: { next: string }) {
  const t = useTranslations("auth.signIn");
  const [state, action] = useActionState<FormState, FormData>(requestCodeAction, {});
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <input type="hidden" name="next" value={next} />
      <Field
        id="identifier"
        name="identifier"
        label={t("identifierLabel")}
        placeholder={t("identifierPlaceholder")}
        autoComplete="username"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        required
        defaultValue={state.data?.identifier}
        error={state.fieldErrors?.identifier}
      />
      <SubmitButton>{t("submit")}</SubmitButton>
    </form>
  );
}
