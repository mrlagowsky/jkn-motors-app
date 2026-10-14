"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import type { FormState } from "@/server/actions";
import { verifyCodeAction } from "../actions";

export function CodeForm({ next }: { next: string }) {
  const t = useTranslations("auth.code");
  const [state, action] = useActionState<FormState, FormData>(verifyCodeAction, {});
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <input type="hidden" name="next" value={next} />
      <Field
        id="code"
        name="code"
        label={t("codeLabel")}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={7}
        required
        autoFocus
        className="[&_input]:text-center [&_input]:text-2xl [&_input]:tracking-[0.4em]"
      />
      <SubmitButton>{t("submit")}</SubmitButton>
    </form>
  );
}
