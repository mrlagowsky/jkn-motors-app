"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { SubmitButton } from "@/components/ui/button";
import { Field, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import type { FormState } from "@/server/actions";

const TOGGLES = ["service_reminders", "marketing_sms", "marketing_email", "media_use"] as const;

export function ActivationForm({
  action: serverAction,
  token,
  firstName,
  lastName,
  privacyNotice,
  current,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  token?: string;
  firstName: string;
  lastName: string;
  privacyNotice: string | null;
  current?: Partial<Record<(typeof TOGGLES)[number], boolean>>;
}) {
  const t = useTranslations("activation");
  const tc = useTranslations("consents");
  const [state, action] = useActionState<FormState, FormData>(serverAction, {});
  return (
    <form action={action} className="space-y-8" noValidate>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {token && <input type="hidden" name="token" value={token} />}
      <div className="space-y-4">
        <Field
          id="firstName"
          name="firstName"
          label={t("firstName")}
          defaultValue={firstName}
          autoComplete="given-name"
          required
          error={state.fieldErrors?.firstName}
        />
        <Field id="lastName" name="lastName" label={t("lastName")} defaultValue={lastName} autoComplete="family-name" />
      </div>

      <section aria-labelledby="consents-title" className="space-y-2">
        <Eyebrow>
          <span id="consents-title">{t("consentsTitle")}</span>
        </Eyebrow>
        <p className="text-[15px] text-muted">{t("consentsLead")}</p>
        <div className="divide-y divide-line">
          {TOGGLES.map((key) => (
            <Toggle
              key={key}
              id={key}
              name={key}
              label={tc(`${key}.label`)}
              hint={tc(`${key}.hint`)}
              defaultChecked={current?.[key] ?? false}
            />
          ))}
        </div>
      </section>

      <section aria-labelledby="notice-title" className="space-y-2">
        <h2 id="notice-title" className="label text-muted">
          {t("noticeTitle")}
        </h2>
        <p className="whitespace-pre-line text-[15px] text-muted">{privacyNotice ?? t("noticeMissing")}</p>
      </section>

      <SubmitButton>{t("submit")}</SubmitButton>
    </form>
  );
}
